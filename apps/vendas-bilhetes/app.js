/* ============================================================
   Bilhete Premiado — controle de vendas
   App de página única, sem dependências.
   Guarda os dados na nuvem do artefato quando disponível
   (sincroniza iPhone/iPad) e no próprio aparelho caso contrário.
   ============================================================ */

(function () {
  'use strict';

  /* ---------------------------------------------------------
     Parâmetros e utilidades
     --------------------------------------------------------- */

  var PARAMS_PADRAO = {
    empresa: 'Bilhete Premiado',
    valorBilhete: 2.5,
    comissaoBaixa: 1,
    comissaoAlta: 1.2,
    limite: 50
  };

  var CHAVE_LOCAL = 'bilhete-premiado/v1';

  var brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  var brlCurto = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  var inteiro = new Intl.NumberFormat('pt-BR');

  function moeda(n) { return brl.format(Number(n) || 0); }
  function numero(n) { return inteiro.format(Number(n) || 0); }
  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function novoId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function iso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function hoje() { return iso(new Date()); }
  function paraData(s) {
    var p = String(s || '').split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function dataCurta(s) {
    var p = String(s || '').split('-');
    return p[2] + '/' + p[1];
  }
  function dataLonga(s) {
    var d = paraData(s);
    var dias = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
    return dias[d.getDay()] + ', ' + p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear();
  }
  function p2(n) { return String(n).padStart(2, '0'); }
  function somaDias(s, n) {
    var d = paraData(s);
    d.setDate(d.getDate() + n);
    return iso(d);
  }

  /* ---------------------------------------------------------
     Regra de negócio (mesma da planilha)
     comissão/bilhete = bilhetes >= limite ? comissão alta : comissão baixa
     comissão total   = bilhetes x comissão/bilhete
     faturamento      = bilhetes x valor do bilhete
     lucro da empresa = faturamento - comissão total
     --------------------------------------------------------- */

  function comissaoUnitaria(bilhetes, p) {
    return Number(bilhetes) >= Number(p.limite) ? Number(p.comissaoAlta) : Number(p.comissaoBaixa);
  }

  function calcular(l) {
    var bilhetes = Number(l.bilhetes) || 0;
    var comissao = r2(bilhetes * (Number(l.comissaoUnit) || 0));
    var faturamento = r2(bilhetes * (Number(l.valorBilhete) || 0));
    return { bilhetes: bilhetes, comissao: comissao, faturamento: faturamento, lucro: r2(faturamento - comissao) };
  }

  function totalizar(lista) {
    return lista.reduce(function (acc, l) {
      var c = calcular(l);
      acc.bilhetes += c.bilhetes;
      acc.comissao = r2(acc.comissao + c.comissao);
      acc.faturamento = r2(acc.faturamento + c.faturamento);
      acc.lucro = r2(acc.lucro + c.lucro);
      return acc;
    }, { bilhetes: 0, comissao: 0, faturamento: 0, lucro: 0 });
  }

  /* ---------------------------------------------------------
     Estado
     --------------------------------------------------------- */

  var estado = {
    params: Object.assign({}, PARAMS_PADRAO),
    vendedores: [],
    lancamentos: [],
    aba: 'resumo',
    periodo: 'mes',
    de: '',
    ate: '',
    filtroVendedor: '',
    filtroLocalidade: '',
    backend: 'local',
    exemplo: false,
    pronto: false,
    modal: null
  };

  /* ---------------------------------------------------------
     Capacidades do artefato (nuvem, download)
     --------------------------------------------------------- */

  var capCache = {};
  function cap(nome) {
    if (!window.claude || typeof window.claude.use !== 'function') return Promise.resolve(null);
    if (!capCache[nome]) {
      capCache[nome] = window.claude.use(nome).catch(function () { return null; });
    }
    return capCache[nome];
  }

  /* ---------------------------------------------------------
     Armazenamento local (aparelho)
     --------------------------------------------------------- */

  var Local = {
    ler: function () {
      try {
        var cru = window.localStorage.getItem(CHAVE_LOCAL);
        if (!cru) return null;
        var d = JSON.parse(cru);
        return {
          params: Object.assign({}, PARAMS_PADRAO, d.params || {}),
          vendedores: Array.isArray(d.vendedores) ? d.vendedores : [],
          lancamentos: Array.isArray(d.lancamentos) ? d.lancamentos : []
        };
      } catch (e) { return null; }
    },
    gravar: function () {
      try {
        window.localStorage.setItem(CHAVE_LOCAL, JSON.stringify({
          params: estado.params,
          vendedores: estado.vendedores,
          lancamentos: estado.lancamentos
        }));
      } catch (e) { /* modo privado, cota cheia: segue em memória */ }
    }
  };

  /* ---------------------------------------------------------
     Armazenamento na nuvem do artefato (sincroniza aparelhos)
     --------------------------------------------------------- */

  var Nuvem = {
    db: null,
    pronta: false,
    iniciar: function (aoMudar) {
      return cap('db').then(function (db) {
        if (!db) return false;
        Nuvem.db = db;
        var recebidos = { params: false, vendedores: false, lancamentos: false };
        function talvezPronta() {
          if (recebidos.params && recebidos.vendedores && recebidos.lancamentos && !Nuvem.pronta) {
            Nuvem.pronta = true;
            aoMudar(true);
          } else if (Nuvem.pronta) {
            aoMudar(false);
          }
        }
        function erro() { /* assinatura encerrada: o app segue com o que já tem */ }

        db.doc('config/params').onSnapshot(function (snap) {
          if (snap.exists) estado.params = Object.assign({}, PARAMS_PADRAO, snap.data());
          recebidos.params = true;
          talvezPronta();
        }, erro);

        db.collection('vendedores').onSnapshot(function (snap) {
          estado.vendedores = snap.docs.map(function (d) {
            return Object.assign({ id: d.id }, d.data());
          });
          recebidos.vendedores = true;
          talvezPronta();
        }, erro);

        db.collection('lancamentos').onSnapshot(function (snap) {
          estado.lancamentos = snap.docs.map(function (d) {
            return Object.assign({ id: d.id }, d.data());
          });
          recebidos.lancamentos = true;
          talvezPronta();
        }, erro);

        return true;
      }).catch(function () { return false; });
    },
    gravarParams: function (p) { return Nuvem.db.doc('config/params').set(p); },
    gravarVendedor: function (v) {
      var corpo = Object.assign({}, v); delete corpo.id;
      return Nuvem.db.collection('vendedores').doc(v.id).set(corpo);
    },
    apagarVendedor: function (id) { return Nuvem.db.collection('vendedores').doc(id).delete(); },
    gravarLancamento: function (l) {
      var corpo = Object.assign({}, l); delete corpo.id;
      return Nuvem.db.collection('lancamentos').doc(l.id).set(corpo);
    },
    apagarLancamento: function (id) { return Nuvem.db.collection('lancamentos').doc(id).delete(); }
  };

  /* ---------------------------------------------------------
     Persistência unificada
     --------------------------------------------------------- */

  function naNuvem() { return estado.backend === 'nuvem' && Nuvem.pronta; }

  function falhaGravacao(e) {
    if (e && e.code === 'quota_exceeded') {
      aviso('Limite de registros atingido. Exporte e apague lançamentos antigos.', 'erro');
    } else {
      aviso('Não foi possível salvar. Tente de novo.', 'erro');
    }
  }

  function salvarParams() {
    if (naNuvem()) return Nuvem.gravarParams(estado.params).catch(falhaGravacao);
    Local.gravar();
    return Promise.resolve();
  }
  function salvarVendedor(v) {
    if (naNuvem()) return Nuvem.gravarVendedor(v).catch(falhaGravacao);
    Local.gravar();
    return Promise.resolve();
  }
  function removerVendedor(id) {
    if (naNuvem()) return Nuvem.apagarVendedor(id).catch(falhaGravacao);
    Local.gravar();
    return Promise.resolve();
  }
  function salvarLancamento(l) {
    if (naNuvem()) return Nuvem.gravarLancamento(l).catch(falhaGravacao);
    Local.gravar();
    return Promise.resolve();
  }
  function removerLancamento(id) {
    if (naNuvem()) return Nuvem.apagarLancamento(id).catch(falhaGravacao);
    Local.gravar();
    return Promise.resolve();
  }

  /* ---------------------------------------------------------
     Dados de exemplo (só em memória, nunca gravados)
     --------------------------------------------------------- */

  function montarExemplo() {
    var nomes = ['João Silva', 'Maria Souza', 'Carlos Lima'];
    var vendedores = nomes.map(function (n, i) {
      return { id: 'exemplo-v' + i, nome: n, ativo: true, criadoEm: hoje() };
    });
    var qtds = [[62, 48], [35, 54], [50, 22], [71, 40], [58, 61], [44, 33], [66, 52]];
    var lancamentos = [];
    qtds.forEach(function (par, d) {
      var data = somaDias(hoje(), -(qtds.length - 1 - d));
      par.forEach(function (b, vi) {
        lancamentos.push({
          id: 'exemplo-l' + d + '-' + vi,
          data: data,
          vendedorId: vendedores[(d + vi) % vendedores.length].id,
          vendedorNome: vendedores[(d + vi) % vendedores.length].nome,
          bilhetes: b,
          valorBilhete: PARAMS_PADRAO.valorBilhete,
          comissaoUnit: comissaoUnitaria(b, PARAMS_PADRAO),
          obs: ''
        });
      });
    });
    return { vendedores: vendedores, lancamentos: lancamentos };
  }

  function limparExemplo() {
    if (!estado.exemplo) return;
    estado.exemplo = false;
    estado.vendedores = [];
    estado.lancamentos = [];
  }

  /* ---------------------------------------------------------
     Período e filtros
     --------------------------------------------------------- */

  var PERIODOS = [
    { id: 'hoje', rotulo: 'Hoje' },
    { id: '7d', rotulo: '7 dias' },
    { id: 'mes', rotulo: 'Este mês' },
    { id: 'mesPassado', rotulo: 'Mês passado' },
    { id: 'tudo', rotulo: 'Tudo' },
    { id: 'custom', rotulo: 'Escolher datas' }
  ];

  function intervalo() {
    var agora = new Date();
    var ano = agora.getFullYear(), mes = agora.getMonth();
    switch (estado.periodo) {
      case 'hoje': return { de: hoje(), ate: hoje() };
      case '7d': return { de: somaDias(hoje(), -6), ate: hoje() };
      case 'mes': return { de: iso(new Date(ano, mes, 1)), ate: iso(new Date(ano, mes + 1, 0)) };
      case 'mesPassado': return { de: iso(new Date(ano, mes - 1, 1)), ate: iso(new Date(ano, mes, 0)) };
      case 'custom': return { de: estado.de || hoje(), ate: estado.ate || hoje() };
      default: return { de: '', ate: '' };
    }
  }

  function rotuloPeriodo() {
    var r = intervalo();
    if (!r.de) return 'Todo o período';
    if (r.de === r.ate) return dataLonga(r.de);
    return dataCurta(r.de) + ' a ' + dataCurta(r.ate) + '/' + paraData(r.ate).getFullYear();
  }

  function lancamentosDoPeriodo(comFiltroVendedor) {
    var r = intervalo();
    return estado.lancamentos.filter(function (l) {
      if (r.de && (l.data < r.de || l.data > r.ate)) return false;
      if (comFiltroVendedor && estado.filtroVendedor && l.vendedorId !== estado.filtroVendedor) return false;
      if (estado.filtroLocalidade && l.localidade !== estado.filtroLocalidade) return false;
      return true;
    }).sort(function (a, b) {
      if (a.data === b.data) return String(b.id).localeCompare(String(a.id));
      return a.data < b.data ? 1 : -1;
    });
  }

  function nomeVendedor(l) {
    var v = estado.vendedores.filter(function (x) { return x.id === l.vendedorId; })[0];
    return v ? v.nome : (l.vendedorNome || 'Sem vendedor');
  }

  function vendedoresAtivos() {
    return estado.vendedores.filter(function (v) { return v.ativo !== false; });
  }

  function resumoPorVendedor(lista) {
    var mapa = {};
    lista.forEach(function (l) {
      var chave = l.vendedorId || ('nome:' + (l.vendedorNome || '—'));
      if (!mapa[chave]) mapa[chave] = { id: l.vendedorId, nome: nomeVendedor(l), bilhetes: 0, comissao: 0, faturamento: 0, lucro: 0, dias: {} };
      var c = calcular(l);
      var m = mapa[chave];
      m.bilhetes += c.bilhetes;
      m.comissao = r2(m.comissao + c.comissao);
      m.faturamento = r2(m.faturamento + c.faturamento);
      m.lucro = r2(m.lucro + c.lucro);
      m.dias[l.data] = true;
    });
    return Object.keys(mapa).map(function (k) {
      mapa[k].diasTrabalhados = Object.keys(mapa[k].dias).length;
      return mapa[k];
    }).sort(function (a, b) { return b.bilhetes - a.bilhetes; });
  }

  /* ---------------------------------------------------------
     Ícones
     --------------------------------------------------------- */

  var ICONES = {
    resumo: '<path d="M3 13h4v7H3zM10 4h4v16h-4zM17 9h4v11h-4z"/>',
    lancar: '<path d="M12 5v14M5 12h14" stroke-linecap="round"/>',
    vendas: '<path d="M4 6h16M4 12h16M4 18h10" stroke-linecap="round"/>',
    vendedores: '<path d="M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1"/><circle cx="9.5" cy="7" r="3.2"/><path d="M17 11.5a3 3 0 1 0-1.6-5.5"/><path d="M21 19v-1a3.6 3.6 0 0 0-2.6-3.4"/>',
    ajustes: '<circle cx="12" cy="12" r="3"/><path d="M19.4 14a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V20a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7.5 18l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 4 12.5H4a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 5.6 6l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.1V2a2 2 0 1 1 4 0v.1A1.6 1.6 0 0 0 17.8 3.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1h.2a2 2 0 1 1 0 4H22a1.6 1.6 0 0 0-1.5 1z"/>'
  };

  function icone(nome) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true">' + ICONES[nome] + '</svg>';
  }

  var ABAS = [
    { id: 'resumo', rotulo: 'Resumo' },
    { id: 'lancar', rotulo: 'Lançar' },
    { id: 'vendas', rotulo: 'Vendas' },
    { id: 'vendedores', rotulo: 'Vendedores' },
    { id: 'ajustes', rotulo: 'Ajustes' }
  ];

  /* ---------------------------------------------------------
     Blocos reutilizáveis
     --------------------------------------------------------- */

  function chipsPeriodo() {
    var html = '<div class="chips" role="group" aria-label="Período">';
    PERIODOS.forEach(function (p) {
      html += '<button class="chip" type="button" data-acao="periodo" data-valor="' + p.id + '" aria-pressed="' + (estado.periodo === p.id) + '">' + esc(p.rotulo) + '</button>';
    });
    html += '</div>';
    if (estado.periodo === 'custom') {
      var r = intervalo();
      html += '<div class="row" style="margin-top:10px">' +
        '<div class="field"><label for="f-de">De</label><input class="input" type="date" id="f-de" data-acao="data-de" value="' + esc(r.de) + '"></div>' +
        '<div class="field"><label for="f-ate">Até</label><input class="input" type="date" id="f-ate" data-acao="data-ate" value="' + esc(r.ate) + '"></div>' +
        '</div>';
    }
    return html;
  }

  function bannerExemplo() {
    if (!estado.exemplo) return '';
    return '<div class="card" style="border-color:var(--gold-line);background:var(--gold-soft)">' +
      '<div class="card-body" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
      '<div style="flex:1;min-width:180px"><strong style="font-family:var(--font-display)">Dados de exemplo</strong>' +
      '<div class="muted">Para você ver como fica. Nada foi salvo ainda.</div></div>' +
      '<button class="btn btn-sm btn-ghost" data-acao="limpar-exemplo" type="button">Começar do zero</button>' +
      '</div></div>';
  }

  /* ---------------------------------------------------------
     Aba: Resumo
     --------------------------------------------------------- */

  function viewResumo() {
    var lista = lancamentosDoPeriodo(false);
    var t = totalizar(lista);
    var ranking = resumoPorVendedor(lista).slice(0, 5);
    var maiorLucro = ranking.length ? ranking[0] : null;

    var html = '<div class="stack">';
    html += bannerExemplo();
    html += '<div>' + chipsPeriodo() + '</div>';

    html += '<div class="stats">' +
      '<div class="stat is-hero"><span class="stat-label">Lucro da empresa</span>' +
      '<span class="stat-value">' + esc(moeda(t.lucro)) + '</span>' +
      '<span class="stat-note">' + esc(rotuloPeriodo()) + '</span></div>' +

      '<div class="stat"><span class="stat-label">Bilhetes</span>' +
      '<span class="stat-value">' + esc(numero(t.bilhetes)) + '</span>' +
      '<span class="stat-note">' + lista.length + ' lançamento' + (lista.length === 1 ? '' : 's') + '</span></div>' +

      '<div class="stat"><span class="stat-label">Faturamento</span>' +
      '<span class="stat-value">' + esc(moeda(t.faturamento)) + '</span>' +
      '<span class="stat-note">' + esc(moeda(estado.params.valorBilhete)) + ' por bilhete</span></div>' +

      '<div class="stat"><span class="stat-label">Comissões</span>' +
      '<span class="stat-value stat-gold">' + esc(moeda(t.comissao)) + '</span>' +
      '<span class="stat-note">' + (t.faturamento > 0 ? Math.round(t.comissao / t.faturamento * 100) + '% do faturamento' : 'pagas aos vendedores') + '</span></div>' +
      '</div>';

    html += '<div class="two-col">';

    html += '<div class="card"><div class="card-head"><h2>Movimento do período</h2>' +
      '<span class="eyebrow">' + esc(rotuloPeriodo()) + '</span></div>' +
      '<div class="card-body">' + grafico(lista) + '</div></div>';

    html += '<div class="card"><div class="card-head"><h2>Vendedores</h2>' +
      (maiorLucro ? '<span class="eyebrow">Líder: ' + esc(maiorLucro.nome.split(' ')[0]) + '</span>' : '') +
      '</div><div class="card-body">';
    if (!ranking.length) {
      html += '<p class="muted" style="margin:0">Nenhuma venda lançada neste período.</p>';
    } else {
      html += '<div class="stack" style="gap:10px">';
      var teto = Math.max.apply(null, ranking.map(function (v) { return v.bilhetes; }));
      ranking.forEach(function (v) {
        var pct = teto ? Math.round(v.bilhetes / teto * 100) : 0;
        html += '<div>' +
          '<div style="display:flex;justify-content:space-between;gap:10px;font-size:13.5px">' +
          '<span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(v.nome) + '</span>' +
          '<span class="num">' + numero(v.bilhetes) + ' bilh. · ' + esc(moeda(v.comissao)) + '</span></div>' +
          '<div style="height:6px;border-radius:3px;background:var(--surface-3);margin-top:5px;overflow:hidden">' +
          '<div style="height:100%;width:' + pct + '%;background:var(--accent);border-radius:3px"></div></div>' +
          '</div>';
      });
      html += '</div>';
    }
    html += '</div></div>';

    html += '</div>'; // two-col

    html += '<div><div class="section-title"><h2>Últimos lançamentos</h2>' +
      '<button class="btn btn-sm btn-ghost" type="button" data-acao="aba" data-valor="vendas">Ver todos</button></div>';
    var ultimos = lista.slice(0, 5);
    if (!ultimos.length) {
      html += '<div class="empty"><strong>Nada lançado ainda</strong>Toque em “Lançar” para registrar a primeira venda.</div>';
    } else {
      html += '<div class="entries">' + ultimos.map(itemLancamento).join('') + '</div>';
    }
    html += '</div>';

    html += '</div>';
    return html;
  }

  function itemLancamento(l) {
    var c = calcular(l);
    return '<button class="entry" type="button" data-acao="editar-lancamento" data-id="' + esc(l.id) + '">' +
      '<span class="entry-name">' + esc(nomeVendedor(l)) + '</span>' +
      '<span class="entry-meta">' + dataCurta(l.data) + ' · ' + numero(c.bilhetes) + ' bilhetes · comissão ' + esc(moeda(c.comissao)) + '</span>' +
      '<span class="entry-value">' + esc(moeda(c.faturamento)) + '<small>lucro ' + esc(moeda(c.lucro)) + '</small></span>' +
      '</button>';
  }

  /* ---------------------------------------------------------
     Gráfico (barras empilhadas: lucro + comissão = faturamento)
     --------------------------------------------------------- */

  function grafico(lista) {
    if (!lista.length) return '<p class="muted" style="margin:0">Sem dados para o gráfico.</p>';

    var porDia = {};
    lista.forEach(function (l) {
      var c = calcular(l);
      if (!porDia[l.data]) porDia[l.data] = { lucro: 0, comissao: 0 };
      porDia[l.data].lucro = r2(porDia[l.data].lucro + c.lucro);
      porDia[l.data].comissao = r2(porDia[l.data].comissao + c.comissao);
    });

    var dias = Object.keys(porDia).sort();
    var agruparPorMes = dias.length > 31;
    if (agruparPorMes) {
      var porMes = {};
      dias.forEach(function (d) {
        var m = d.slice(0, 7);
        if (!porMes[m]) porMes[m] = { lucro: 0, comissao: 0 };
        porMes[m].lucro = r2(porMes[m].lucro + porDia[d].lucro);
        porMes[m].comissao = r2(porMes[m].comissao + porDia[d].comissao);
      });
      porDia = porMes;
      dias = Object.keys(porMes).sort().slice(-24);
    }

    var L = 46, R = 8, T = 10, B = 20, W = 340, H = 140;
    var areaW = W - L - R, areaH = H - T - B;
    var teto = Math.max.apply(null, dias.map(function (d) { return porDia[d].lucro + porDia[d].comissao; }));
    if (!teto || teto <= 0) teto = 1;
    var escala = Math.pow(10, Math.floor(Math.log10(teto)));
    var topo = Math.ceil(teto / escala) * escala;
    var passo = areaW / dias.length;
    var largura = Math.max(3, Math.min(26, passo * 0.62));

    var svg = '<div class="chart-wrap"><svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Lucro e comissões por dia">';
    [0, 0.5, 1].forEach(function (f) {
      var y = T + areaH - areaH * f;
      svg += '<line class="grid" x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '"/>';
      svg += '<text class="lbl" x="' + (L - 5) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end">' + esc(brlCurto.format(topo * f)) + '</text>';
    });

    dias.forEach(function (d, i) {
      var v = porDia[d];
      var x = L + passo * i + (passo - largura) / 2;
      var hLucro = areaH * (v.lucro / topo);
      var hCom = areaH * (v.comissao / topo);
      var yCom = T + areaH - hCom;
      var yLucro = yCom - hLucro;
      svg += '<rect class="bar-com" x="' + x.toFixed(1) + '" y="' + yCom.toFixed(1) + '" width="' + largura.toFixed(1) + '" height="' + Math.max(0, hCom).toFixed(1) + '" rx="1"/>';
      svg += '<rect class="bar" x="' + x.toFixed(1) + '" y="' + yLucro.toFixed(1) + '" width="' + largura.toFixed(1) + '" height="' + Math.max(0, hLucro).toFixed(1) + '" rx="1"/>';
    });

    var passoRotulo = Math.ceil(dias.length / 7);
    dias.forEach(function (d, i) {
      if (i % passoRotulo !== 0 && i !== dias.length - 1) return;
      var x = L + passo * i + passo / 2;
      var texto = agruparPorMes ? d.slice(5, 7) + '/' + d.slice(2, 4) : dataCurta(d);
      svg += '<text class="lbl" x="' + x.toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle">' + esc(texto) + '</text>';
    });

    svg += '</svg></div>';
    svg += '<div class="legend">' +
      '<span><i style="background:var(--accent)"></i>Lucro da empresa</span>' +
      '<span><i style="background:var(--gold)"></i>Comissões</span>' +
      '<span class="muted">Altura da barra = faturamento</span></div>';
    return svg;
  }

  /* ---------------------------------------------------------
     Aba: Lançar
     --------------------------------------------------------- */

  var rascunho = { data: '', vendedorId: '', bilhetes: '', obs: '' };

  function viewLancar() {
    if (!rascunho.data) rascunho.data = hoje();
    var ativos = vendedoresAtivos();
    if (!rascunho.vendedorId && ativos.length) rascunho.vendedorId = ativos[0].id;

    var html = '<div class="stack">';
    html += bannerExemplo();
    html += '<div class="section-title"><h2>Lançar venda</h2><span class="eyebrow">Novo bilhete vendido</span></div>';

    html += '<div class="card"><div class="card-body"><div class="stack">';

    html += '<div class="field"><label for="l-data">Data</label>' +
      '<input class="input" type="date" id="l-data" data-campo="data" value="' + esc(rascunho.data) + '"></div>';

    html += '<div class="field"><label for="l-vendedor">Vendedor</label>';
    if (!ativos.length) {
      html += '<p class="muted" style="margin:0 0 8px">Cadastre um vendedor para começar.</p>' +
        '<button class="btn btn-ghost btn-block" type="button" data-acao="novo-vendedor">Cadastrar vendedor</button>';
    } else {
      html += '<select class="select" id="l-vendedor" data-campo="vendedorId">' +
        ativos.map(function (v) {
          return '<option value="' + esc(v.id) + '"' + (v.id === rascunho.vendedorId ? ' selected' : '') + '>' + esc(v.nome) + '</option>';
        }).join('') +
        '</select>' +
        '<button class="btn btn-sm btn-ghost" type="button" data-acao="novo-vendedor" style="align-self:flex-start;margin-top:2px">+ Novo vendedor</button>';
    }
    html += '</div>';

    html += '<div class="field"><label for="l-bilhetes">Bilhetes vendidos</label>' +
      '<input class="input input-big" type="number" inputmode="numeric" min="0" step="1" id="l-bilhetes" ' +
      'placeholder="0" data-campo="bilhetes" value="' + esc(rascunho.bilhetes) + '">' +
      '<span class="field-hint">A partir de ' + numero(estado.params.limite) + ' bilhetes no dia, a comissão sobe para ' + esc(moeda(estado.params.comissaoAlta)) + ' por bilhete.</span></div>';

    html += '<div class="field"><label for="l-obs">Observação (opcional)</label>' +
      '<input class="input" type="text" id="l-obs" maxlength="120" placeholder="Ex.: feira do centro" data-campo="obs" value="' + esc(rascunho.obs) + '"></div>';

    html += '<div id="previa">' + previaLancamento() + '</div>';

    html += '<button class="btn btn-primary btn-block" type="button" data-acao="salvar-lancamento"' + (ativos.length ? '' : ' disabled') + '>Salvar lançamento</button>';

    html += '</div></div></div>';
    html += '</div>';
    return html;
  }

  function previaLancamento() {
    var bilhetes = Number(rascunho.bilhetes) || 0;
    var p = estado.params;
    var unit = comissaoUnitaria(bilhetes, p);
    var c = calcular({ bilhetes: bilhetes, valorBilhete: p.valorBilhete, comissaoUnit: unit });
    var faixaAlta = bilhetes >= Number(p.limite) && bilhetes > 0;

    return '<dl class="ticket"><div class="ticket-rows">' +
      '<div class="ticket-row"><dt>Comissão por bilhete' +
      (faixaAlta ? '<span class="tier-badge">Faixa maior</span>' : '') +
      '</dt><dd>' + esc(moeda(unit)) + '</dd></div>' +
      '<div class="ticket-row"><dt>Comissão do vendedor</dt><dd>' + esc(moeda(c.comissao)) + '</dd></div>' +
      '<div class="ticket-row"><dt>Faturamento</dt><dd>' + esc(moeda(c.faturamento)) + '</dd></div>' +
      '<div class="ticket-row is-total"><dt>Lucro da empresa</dt><dd>' + esc(moeda(c.lucro)) + '</dd></div>' +
      '</div></dl>';
  }

  function atualizarPrevia() {
    var alvo = document.getElementById('previa');
    if (alvo) alvo.innerHTML = previaLancamento();
  }

  function salvarDoRascunho() {
    var bilhetes = Math.floor(Number(rascunho.bilhetes));
    if (!rascunho.vendedorId) return aviso('Escolha um vendedor.', 'erro');
    if (!(bilhetes > 0)) return aviso('Informe quantos bilhetes foram vendidos.', 'erro');
    if (!rascunho.data) return aviso('Informe a data.', 'erro');

    garantirVendedorReal();

    var existente = estado.lancamentos.filter(function (l) {
      return l.data === rascunho.data && l.vendedorId === rascunho.vendedorId;
    })[0];

    if (existente) {
      abrirModal({
        tipo: 'duplicado',
        dados: { existente: existente, bilhetes: bilhetes }
      });
      return;
    }
    gravarNovoLancamento(bilhetes);
  }

  function gravarNovoLancamento(bilhetes) {
    var v = estado.vendedores.filter(function (x) { return x.id === rascunho.vendedorId; })[0];
    var l = {
      id: novoId(),
      data: rascunho.data,
      vendedorId: rascunho.vendedorId,
      vendedorNome: v ? v.nome : '',
      bilhetes: bilhetes,
      valorBilhete: Number(estado.params.valorBilhete),
      comissaoUnit: comissaoUnitaria(bilhetes, estado.params),
      obs: rascunho.obs || '',
      criadoEm: new Date().toISOString()
    };
    estado.lancamentos.push(l);
    salvarLancamento(l);
    rascunho.bilhetes = '';
    rascunho.obs = '';
    aviso(numero(bilhetes) + ' bilhetes lançados · lucro ' + moeda(calcular(l).lucro));
    render();
  }

  /* ---------------------------------------------------------
     Aba: Vendas
     --------------------------------------------------------- */

  function viewVendas() {
    var lista = lancamentosDoPeriodo(true);
    var t = totalizar(lista);

    var html = '<div class="stack">';
    html += bannerExemplo();
    html += '<div class="section-title"><h2>Vendas</h2><span class="eyebrow">' + lista.length + ' lançamento' + (lista.length === 1 ? '' : 's') + '</span></div>';
    html += '<div>' + chipsPeriodo() + '</div>';

    var localidades = new Set(estado.lancamentos.map(function (l) { return l.localidade || ''; }).filter(Boolean));
    if (localidades.size > 1) {
      html += '<div class="field"><label for="f-localidade">Localidade</label>' +
        '<select class="select" id="f-localidade" data-acao="filtro-localidade">' +
        '<option value="">Todas as localidades</option>' +
        Array.from(localidades).sort().map(function (loc) {
          return '<option value="' + esc(loc) + '"' + (loc === estado.filtroLocalidade ? ' selected' : '') + '>' + esc(loc) + '</option>';
        }).join('') + '</select></div>';
    }

    html += '<div class="field"><label for="f-vendedor">Vendedor</label>' +
      '<select class="select" id="f-vendedor" data-acao="filtro-vendedor">' +
      '<option value="">Todos os vendedores</option>' +
      estado.vendedores.map(function (v) {
        return '<option value="' + esc(v.id) + '"' + (v.id === estado.filtroVendedor ? ' selected' : '') + '>' + esc(v.nome) + '</option>';
      }).join('') + '</select></div>';

    html += '<div class="stats"><div class="stat"><span class="stat-label">Bilhetes</span><span class="stat-value">' + esc(numero(t.bilhetes)) + '</span></div>' +
      '<div class="stat"><span class="stat-label">Faturamento</span><span class="stat-value">' + esc(moeda(t.faturamento)) + '</span></div>' +
      '<div class="stat"><span class="stat-label">Comissões</span><span class="stat-value stat-gold">' + esc(moeda(t.comissao)) + '</span></div>' +
      '<div class="stat"><span class="stat-label">Lucro</span><span class="stat-value stat-pos">' + esc(moeda(t.lucro)) + '</span></div></div>';

    if (!lista.length) {
      html += '<div class="empty"><strong>Nenhum lançamento</strong>Ajuste o período ou lance uma venda nova.</div>';
    } else {
      var grupos = {};
      lista.forEach(function (l) { (grupos[l.data] = grupos[l.data] || []).push(l); });
      Object.keys(grupos).sort().reverse().forEach(function (dia) {
        var td = totalizar(grupos[dia]);
        html += '<div class="day-group"><div class="day-head">' +
          '<span class="day-date">' + esc(dataLonga(dia)) + '</span>' +
          '<span class="day-total">' + numero(td.bilhetes) + ' bilhetes · ' + esc(moeda(td.faturamento)) + '</span></div>' +
          '<div class="entries">' + grupos[dia].map(itemLancamento).join('') + '</div></div>';
      });
    }

    html += '<button class="btn btn-ghost btn-block" type="button" data-acao="exportar-csv">Exportar este período (CSV para Excel)</button>';
    html += '</div>';
    return html;
  }

  /* ---------------------------------------------------------
     Aba: Vendedores
     --------------------------------------------------------- */

  function viewVendedores() {
    var lista = lancamentosDoPeriodo(false);
    var resumo = resumoPorVendedor(lista);
    var t = totalizar(lista);

    var html = '<div class="stack">';
    html += bannerExemplo();
    html += '<div class="section-title"><h2>Resumo por vendedor</h2><span class="eyebrow">' + esc(rotuloPeriodo()) + '</span></div>';
    html += '<div>' + chipsPeriodo() + '</div>';

    if (!resumo.length) {
      html += '<div class="empty"><strong>Sem vendas no período</strong>Os totais aparecem aqui assim que houver lançamentos.</div>';
    } else {
      html += '<div class="table-wrap"><table><thead><tr>' +
        '<th>Vendedor</th><th>Bilhetes</th><th>Comissão</th><th>Faturamento</th><th>Lucro</th><th>Dias</th>' +
        '</tr></thead><tbody>';
      resumo.forEach(function (v) {
        html += '<tr><td>' + esc(v.nome) + '</td>' +
          '<td class="num">' + numero(v.bilhetes) + '</td>' +
          '<td class="num">' + esc(moeda(v.comissao)) + '</td>' +
          '<td class="num">' + esc(moeda(v.faturamento)) + '</td>' +
          '<td class="num">' + esc(moeda(v.lucro)) + '</td>' +
          '<td class="num">' + v.diasTrabalhados + '</td></tr>';
      });
      html += '</tbody><tfoot><tr><td>Total geral</td>' +
        '<td class="num">' + numero(t.bilhetes) + '</td>' +
        '<td class="num">' + esc(moeda(t.comissao)) + '</td>' +
        '<td class="num">' + esc(moeda(t.faturamento)) + '</td>' +
        '<td class="num">' + esc(moeda(t.lucro)) + '</td><td></td></tr></tfoot></table></div>';
    }

    html += '<div class="section-title" style="margin-top:6px"><h2>Cadastro</h2>' +
      '<button class="btn btn-sm btn-primary" type="button" data-acao="novo-vendedor">+ Vendedor</button></div>';

    if (!estado.vendedores.length) {
      html += '<div class="empty"><strong>Nenhum vendedor cadastrado</strong>Cadastre quem vende os bilhetes para começar a lançar.</div>';
    } else {
      html += '<div class="entries">';
      estado.vendedores.forEach(function (v) {
        var qtd = estado.lancamentos.filter(function (l) { return l.vendedorId === v.id; }).length;
        html += '<div class="seller-row">' +
          '<span class="seller-name">' + esc(v.nome) + (v.ativo === false ? ' <span class="badge-off">inativo</span>' : '') + '</span>' +
          '<span class="muted">' + qtd + ' lanç.</span>' +
          '<button class="btn btn-sm btn-ghost" type="button" data-acao="editar-vendedor" data-id="' + esc(v.id) + '">Editar</button>' +
          '</div>';
      });
      html += '</div>';
    }

    html += '<button class="btn btn-ghost btn-block" type="button" data-acao="exportar-resumo">Exportar resumo (CSV para Excel)</button>';
    html += '</div>';
    return html;
  }

  /* ---------------------------------------------------------
     Aba: Ajustes
     --------------------------------------------------------- */

  function viewAjustes() {
    var p = estado.params;
    var html = '<div class="stack">';
    html += '<div class="section-title"><h2>Ajustes</h2><span class="eyebrow">Parâmetros do negócio</span></div>';

    html += '<div class="card"><div class="card-body"><div class="stack">' +
      '<div class="field"><label for="p-empresa">Nome da empresa</label>' +
      '<input class="input" type="text" id="p-empresa" maxlength="40" data-param="empresa" value="' + esc(p.empresa) + '"></div>' +

      '<div class="grid-2">' +
      campoNumero('p-valor', 'Valor do bilhete (R$)', 'valorBilhete', p.valorBilhete, '0.01') +
      campoNumero('p-limite', 'Limite de bilhetes/dia', 'limite', p.limite, '1') +
      campoNumero('p-baixa', 'Comissão abaixo do limite (R$)', 'comissaoBaixa', p.comissaoBaixa, '0.01') +
      campoNumero('p-alta', 'Comissão a partir do limite (R$)', 'comissaoAlta', p.comissaoAlta, '0.01') +
      '</div>' +

      '<p class="muted" style="margin:0">Com ' + numero(p.limite) + ' bilhetes ou mais no mesmo lançamento, o vendedor ganha ' +
      esc(moeda(p.comissaoAlta)) + ' por bilhete; abaixo disso, ' + esc(moeda(p.comissaoBaixa)) + '. ' +
      'Alterações valem para os próximos lançamentos — os já registrados guardam os valores usados no dia.</p>' +
      '</div></div></div>';

    html += '<div class="section-title"><h2>Seus dados</h2></div>';
    html += '<div class="card"><div class="card-body"><div class="stack">' +
      '<p class="muted" style="margin:0">' + esc(textoBackend()) + '</p>' +
      '<div class="inline-actions">' +
      '<button class="btn btn-ghost btn-sm" type="button" data-acao="exportar-csv">Exportar vendas (CSV)</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-acao="exportar-resumo">Exportar resumo (CSV)</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-acao="backup">Backup completo (JSON)</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-acao="importar">Restaurar backup</button>' +
      '</div>' +
      '<input type="file" id="arquivo-backup" accept="application/json,.json" hidden>' +
      '<hr class="divider">' +
      '<button class="btn btn-danger btn-sm" type="button" data-acao="apagar-tudo" style="align-self:flex-start">Apagar todos os lançamentos</button>' +
      '</div></div></div>';

    html += '<div class="card"><div class="card-body">' +
      '<span class="eyebrow">Como instalar no iPhone / iPad</span>' +
      '<ol class="muted" style="margin:8px 0 0;padding-left:18px;line-height:1.7">' +
      '<li>Abra este endereço no Safari.</li>' +
      '<li>Toque no botão Compartilhar.</li>' +
      '<li>Escolha “Adicionar à Tela de Início”.</li>' +
      '</ol></div></div>';

    html += '</div>';
    return html;
  }

  function campoNumero(id, rotulo, param, valor, passo) {
    return '<div class="field"><label for="' + id + '">' + esc(rotulo) + '</label>' +
      '<input class="input input-money" type="number" inputmode="decimal" min="0" step="' + passo + '" id="' + id + '" data-param="' + param + '" value="' + esc(valor) + '"></div>';
  }

  function textoBackend() {
    if (estado.backend === 'nuvem') {
      return 'Salvo na nuvem desta conta: os lançamentos aparecem no iPhone e no iPad ao abrir o mesmo endereço.';
    }
    return 'Salvo neste aparelho (armazenamento do navegador). Faça backup de vez em quando para não perder nada.';
  }

  /* ---------------------------------------------------------
     Modais
     --------------------------------------------------------- */

  function abrirModal(m) { estado.modal = m; render(); }
  function fecharModal() { estado.modal = null; render(); }

  function viewModal() {
    var m = estado.modal;
    if (!m) return '';
    var corpo = '';

    if (m.tipo === 'vendedor') {
      var editando = !!m.dados.id;
      corpo = '<h2>' + (editando ? 'Editar vendedor' : 'Novo vendedor') + '</h2>' +
        '<p class="sheet-sub">O nome aparece nos lançamentos e no resumo.</p>' +
        '<div class="stack">' +
        '<div class="field"><label for="m-nome">Nome</label>' +
        '<input class="input" type="text" id="m-nome" maxlength="40" value="' + esc(m.dados.nome || '') + '" placeholder="Ex.: João Silva"></div>';
      if (editando) {
        corpo += '<label class="field" style="flex-direction:row;align-items:center;gap:10px">' +
          '<input type="checkbox" id="m-ativo"' + (m.dados.ativo !== false ? ' checked' : '') + '>' +
          '<span>Ativo (aparece na lista de lançamento)</span></label>';
      }
      corpo += '</div><div class="sheet-actions">' +
        '<button class="btn btn-ghost" type="button" data-acao="fechar-modal">Cancelar</button>' +
        '<button class="btn btn-primary" type="button" data-acao="confirmar-vendedor">Salvar</button></div>';
      if (editando) {
        corpo += '<button class="btn btn-danger btn-block btn-sm" type="button" data-acao="apagar-vendedor" data-id="' + esc(m.dados.id) + '" style="margin-top:10px">Excluir vendedor</button>';
      }

    } else if (m.tipo === 'lancamento') {
      var l = m.dados;
      var c = calcular(l);
      corpo = '<h2>Editar lançamento</h2>' +
        '<p class="sheet-sub">' + esc(nomeVendedor(l)) + ' · ' + esc(dataLonga(l.data)) + '</p>' +
        '<div class="stack">' +
        '<div class="field"><label for="m-data">Data</label><input class="input" type="date" id="m-data" value="' + esc(l.data) + '"></div>' +
        '<div class="field"><label for="m-vendedor">Vendedor</label><select class="select" id="m-vendedor">' +
        estado.vendedores.map(function (v) {
          return '<option value="' + esc(v.id) + '"' + (v.id === l.vendedorId ? ' selected' : '') + '>' + esc(v.nome) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="field"><label for="m-bilhetes">Bilhetes vendidos</label>' +
        '<input class="input input-money" type="number" inputmode="numeric" min="0" step="1" id="m-bilhetes" value="' + esc(l.bilhetes) + '"></div>' +
        '<div class="grid-2">' +
        '<div class="field"><label for="m-valor">Valor do bilhete</label>' +
        '<input class="input input-money" type="number" inputmode="decimal" min="0" step="0.01" id="m-valor" value="' + esc(l.valorBilhete) + '"></div>' +
        '<div class="field"><label for="m-unit">Comissão/bilhete</label>' +
        '<input class="input input-money" type="number" inputmode="decimal" min="0" step="0.01" id="m-unit" value="' + esc(l.comissaoUnit) + '"></div>' +
        '</div>' +
        '<div class="field"><label for="m-obs">Observação</label>' +
        '<input class="input" type="text" id="m-obs" maxlength="120" value="' + esc(l.obs || '') + '"></div>' +
        '<p class="muted" style="margin:0">Hoje: faturamento ' + esc(moeda(c.faturamento)) + ' · comissão ' + esc(moeda(c.comissao)) + ' · lucro ' + esc(moeda(c.lucro)) + '</p>' +
        '<label class="field" style="flex-direction:row;align-items:center;gap:10px">' +
        '<input type="checkbox" id="m-recalcular"><span>Recalcular a comissão pelos parâmetros atuais</span></label>' +
        '</div>' +
        '<div class="sheet-actions">' +
        '<button class="btn btn-ghost" type="button" data-acao="fechar-modal">Cancelar</button>' +
        '<button class="btn btn-primary" type="button" data-acao="confirmar-lancamento" data-id="' + esc(l.id) + '">Salvar</button></div>' +
        '<button class="btn btn-danger btn-block btn-sm" type="button" data-acao="apagar-lancamento" data-id="' + esc(l.id) + '" style="margin-top:10px">Excluir lançamento</button>';

    } else if (m.tipo === 'duplicado') {
      var ex = m.dados.existente;
      corpo = '<h2>Já existe lançamento</h2>' +
        '<p class="sheet-sub">' + esc(nomeVendedor(ex)) + ' já tem ' + numero(ex.bilhetes) + ' bilhetes em ' + esc(dataCurta(ex.data)) + '.</p>' +
        '<div class="stack">' +
        '<button class="btn btn-primary btn-block" type="button" data-acao="somar-duplicado">Somar: ficam ' + numero(Number(ex.bilhetes) + Number(m.dados.bilhetes)) + ' bilhetes</button>' +
        '<button class="btn btn-ghost btn-block" type="button" data-acao="separar-duplicado">Registrar em separado</button>' +
        '<button class="btn btn-ghost btn-block btn-sm" type="button" data-acao="fechar-modal">Cancelar</button>' +
        '</div>';

    } else if (m.tipo === 'confirmar') {
      corpo = '<h2>' + esc(m.dados.titulo) + '</h2>' +
        '<p class="sheet-sub">' + esc(m.dados.texto) + '</p>' +
        '<div class="sheet-actions">' +
        '<button class="btn btn-ghost" type="button" data-acao="fechar-modal">Cancelar</button>' +
        '<button class="btn btn-danger" type="button" data-acao="' + esc(m.dados.acao) + '">' + esc(m.dados.confirmar) + '</button></div>';
    }

    return '<div class="scrim" data-acao="scrim"><div class="sheet" role="dialog" aria-modal="true">' + corpo + '</div></div>';
  }

  /* ---------------------------------------------------------
     Exportação
     --------------------------------------------------------- */

  function csvValor(v) {
    var s = String(v == null ? '' : v);
    if (typeof v === 'number') s = String(v).replace('.', ',');
    return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function montarCsvVendas() {
    var linhas = [['Data', 'Vendedor', 'Bilhetes vendidos', 'Valor do bilhete', 'Comissao/bilhete', 'Comissao total', 'Faturamento', 'Lucro empresa', 'Observacao']];
    lancamentosDoPeriodo(true).slice().reverse().forEach(function (l) {
      var c = calcular(l);
      linhas.push([
        dataCurta(l.data) + '/' + paraData(l.data).getFullYear(),
        nomeVendedor(l), c.bilhetes, Number(l.valorBilhete), Number(l.comissaoUnit),
        c.comissao, c.faturamento, c.lucro, l.obs || ''
      ]);
    });
    var t = totalizar(lancamentosDoPeriodo(true));
    linhas.push([]);
    linhas.push(['TOTAL', '', t.bilhetes, '', '', t.comissao, t.faturamento, t.lucro, '']);
    return linhas.map(function (l) { return l.map(csvValor).join(';'); }).join('\r\n');
  }

  function montarCsvResumo() {
    var linhas = [['Vendedor', 'Bilhetes vendidos', 'Comissao total', 'Faturamento', 'Lucro empresa', 'Dias com venda']];
    var lista = lancamentosDoPeriodo(false);
    resumoPorVendedor(lista).forEach(function (v) {
      linhas.push([v.nome, v.bilhetes, v.comissao, v.faturamento, v.lucro, v.diasTrabalhados]);
    });
    var t = totalizar(lista);
    linhas.push(['TOTAL GERAL', t.bilhetes, t.comissao, t.faturamento, t.lucro, '']);
    return linhas.map(function (l) { return l.map(csvValor).join(';'); }).join('\r\n');
  }

  function baixar(nome, conteudo, mime) {
    if (mime === 'text/csv' && conteudo.charAt(0) !== '\ufeff') conteudo = '\ufeff' + conteudo;
    return cap('downloads').then(function (dl) {
      if (dl) {
        return dl.save({ filename: nome, data: conteudo }).then(function () {
          aviso('Arquivo salvo.');
        }, function (e) {
          if (e && e.code === 'declined') return;
          aviso('Não foi possível salvar o arquivo.', 'erro');
        });
      }
      try {
        var blob = new Blob(['﻿', conteudo], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = nome;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
        aviso('Arquivo gerado.');
      } catch (e) {
        aviso('Este navegador não permitiu baixar o arquivo.', 'erro');
      }
    });
  }

  function restaurarBackup(texto) {
    var d;
    try { d = JSON.parse(texto); } catch (e) { return aviso('Arquivo inválido.', 'erro'); }
    if (!d || !Array.isArray(d.lancamentos)) return aviso('Arquivo não parece um backup deste app.', 'erro');
    limparExemplo();
    estado.params = Object.assign({}, PARAMS_PADRAO, d.params || {});
    estado.vendedores = (d.vendedores || []).map(function (v) {
      return { id: v.id || novoId(), nome: v.nome || 'Sem nome', ativo: v.ativo !== false, criadoEm: v.criadoEm || hoje() };
    });
    estado.lancamentos = d.lancamentos.map(function (l) {
      return {
        id: l.id || novoId(), data: l.data || hoje(), vendedorId: l.vendedorId || '',
        vendedorNome: l.vendedorNome || '', bilhetes: Number(l.bilhetes) || 0,
        valorBilhete: Number(l.valorBilhete) || estado.params.valorBilhete,
        comissaoUnit: Number(l.comissaoUnit) || 0, obs: l.obs || '', criadoEm: l.criadoEm || ''
      };
    });
    if (naNuvem()) {
      var fila = [Nuvem.gravarParams(estado.params)]
        .concat(estado.vendedores.map(Nuvem.gravarVendedor))
        .concat(estado.lancamentos.map(Nuvem.gravarLancamento));
      Promise.all(fila).then(function () { aviso('Backup restaurado.'); }, falhaGravacao);
    } else {
      Local.gravar();
      aviso('Backup restaurado.');
    }
    render();
  }

  /* ---------------------------------------------------------
     Avisos
     --------------------------------------------------------- */

  var timerAviso = null;
  function aviso(texto, tipo) {
    var el = document.getElementById('aviso');
    if (!el) return;
    el.textContent = texto;
    el.hidden = false;
    el.setAttribute('data-kind', tipo || 'ok');
    clearTimeout(timerAviso);
    timerAviso = setTimeout(function () { el.hidden = true; }, 3200);
  }

  /* ---------------------------------------------------------
     Render
     --------------------------------------------------------- */

  function render() {
    var raiz = document.getElementById('root');
    var conteudo = estado.aba === 'resumo' ? viewResumo()
      : estado.aba === 'lancar' ? viewLancar()
        : estado.aba === 'vendas' ? viewVendas()
          : estado.aba === 'vendedores' ? viewVendedores()
            : viewAjustes();

    var iniciais = String(estado.params.empresa || 'BP').trim().split(/\s+/).slice(0, 2)
      .map(function (p) { return p[0]; }).join('').toUpperCase() || 'BP';

    raiz.innerHTML =
      '<div class="app">' +
      '<header class="topbar"><div class="topbar-inner">' +
      '<div class="brand"><span class="brand-mark" aria-hidden="true">' + esc(iniciais) + '</span>' +
      '<span style="min-width:0"><span class="brand-name">' + esc(estado.params.empresa || 'Bilhete Premiado') + '</span>' +
      '<span class="brand-sub">Controle de vendas</span></span></div>' +
      '<span class="sync-dot" data-state="' + estado.backend + '">' + (estado.backend === 'nuvem' ? 'Sincronizado' : 'Neste aparelho') + '</span>' +
      '</div></header>' +
      '<main>' + conteudo + '</main>' +
      '<nav class="tabbar"><div class="tabbar-inner">' +
      ABAS.map(function (a) {
        return '<button class="tab" type="button" data-acao="aba" data-valor="' + a.id + '"' +
          (estado.aba === a.id ? ' aria-current="page"' : '') + '>' + icone(a.id) + '<span>' + esc(a.rotulo) + '</span></button>';
      }).join('') +
      '</div></nav>' +
      '</div>' +
      viewModal() +
      '<div class="toast" id="aviso" role="status" hidden></div>';
  }

  /* Re-render vindo da nuvem: adia enquanto alguém digita, para não
     tirar o foco do campo nem fechar um formulário pela metade. */
  var renderPendente = false;
  function renderSeguro() {
    var ativo = document.activeElement;
    var editando = ativo && /^(INPUT|SELECT|TEXTAREA)$/.test(ativo.tagName);
    if (editando || estado.modal) {
      if (!renderPendente) {
        renderPendente = true;
        setTimeout(function tenta() {
          var a = document.activeElement;
          if ((a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) || estado.modal) {
            setTimeout(tenta, 1500);
            return;
          }
          renderPendente = false;
          render();
        }, 1500);
      }
      return;
    }
    render();
  }

  /* ---------------------------------------------------------
     Eventos
     --------------------------------------------------------- */

  function acaoDe(alvo) {
    var el = alvo.closest('[data-acao]');
    return el ? { acao: el.getAttribute('data-acao'), valor: el.getAttribute('data-valor'), id: el.getAttribute('data-id'), el: el } : null;
  }

  function ligarEventos() {
    var raiz = document.getElementById('root');

    raiz.addEventListener('click', function (ev) {
      var a = acaoDe(ev.target);
      if (!a) return;
      if (a.acao === 'scrim' && ev.target !== a.el) return;

      switch (a.acao) {
        case 'aba':
          estado.aba = a.valor; render(); window.scrollTo({ top: 0 }); break;
        case 'periodo':
          estado.periodo = a.valor;
          if (a.valor === 'custom' && !estado.de) { estado.de = somaDias(hoje(), -30); estado.ate = hoje(); }
          render(); break;
        case 'limpar-exemplo':
          limparExemplo(); Local.gravar(); render(); break;
        case 'salvar-lancamento':
          salvarDoRascunho(); break;
        case 'novo-vendedor':
          abrirModal({ tipo: 'vendedor', dados: {} }); break;
        case 'editar-vendedor':
          abrirModal({ tipo: 'vendedor', dados: Object.assign({}, estado.vendedores.filter(function (v) { return v.id === a.id; })[0]) }); break;
        case 'confirmar-vendedor':
          confirmarVendedor(); break;
        case 'apagar-vendedor':
          apagarVendedor(a.id); break;
        case 'editar-lancamento':
          abrirLancamento(a.id); break;
        case 'confirmar-lancamento':
          confirmarLancamento(a.id); break;
        case 'apagar-lancamento':
          estado.lancamentos = estado.lancamentos.filter(function (l) { return l.id !== a.id; });
          removerLancamento(a.id); fecharModal(); aviso('Lançamento excluído.'); break;
        case 'somar-duplicado': {
          var d = estado.modal.dados;
          var alvo = estado.lancamentos.filter(function (l) { return l.id === d.existente.id; })[0];
          alvo.bilhetes = Number(alvo.bilhetes) + Number(d.bilhetes);
          alvo.comissaoUnit = comissaoUnitaria(alvo.bilhetes, estado.params);
          salvarLancamento(alvo);
          rascunho.bilhetes = ''; rascunho.obs = '';
          fecharModal(); aviso('Somado: ' + numero(alvo.bilhetes) + ' bilhetes no dia.');
          break;
        }
        case 'separar-duplicado': {
          var b = estado.modal.dados.bilhetes;
          estado.modal = null;
          gravarNovoLancamento(b);
          break;
        }
        case 'fechar-modal':
        case 'scrim':
          fecharModal(); break;
        case 'exportar-csv':
          baixar('vendas-bilhetes-' + hoje() + '.csv', montarCsvVendas(), 'text/csv'); break;
        case 'exportar-resumo':
          baixar('resumo-vendedores-' + hoje() + '.csv', montarCsvResumo(), 'text/csv'); break;
        case 'backup':
          baixar('backup-bilhetes-' + hoje() + '.json', JSON.stringify({
            versao: 1, gerado: new Date().toISOString(),
            params: estado.params, vendedores: estado.vendedores, lancamentos: estado.lancamentos
          }, null, 2), 'application/json'); break;
        case 'importar': {
          var input = document.getElementById('arquivo-backup');
          if (input) input.click();
          break;
        }
        case 'apagar-tudo':
          abrirModal({
            tipo: 'confirmar', dados: {
              titulo: 'Apagar todos os lançamentos?',
              texto: 'Os ' + estado.lancamentos.length + ' lançamentos serão excluídos. Vendedores e parâmetros continuam. Não dá para desfazer.',
              confirmar: 'Apagar tudo', acao: 'confirmar-apagar-tudo'
            }
          });
          break;
        case 'confirmar-apagar-tudo': {
          var ids = estado.lancamentos.map(function (l) { return l.id; });
          estado.lancamentos = [];
          if (naNuvem()) { ids.forEach(function (id) { Nuvem.apagarLancamento(id).catch(function () {}); }); }
          else Local.gravar();
          fecharModal(); aviso('Lançamentos apagados.');
          break;
        }
      }
    });

    raiz.addEventListener('input', function (ev) {
      var campo = ev.target.getAttribute('data-campo');
      if (campo) {
        rascunho[campo] = ev.target.value;
        if (campo === 'bilhetes') atualizarPrevia();
        return;
      }
      var param = ev.target.getAttribute('data-param');
      if (param) {
        estado.params[param] = param === 'empresa' ? ev.target.value : (Number(ev.target.value) || 0);
        agendarSalvarParams();
      }
    });

    raiz.addEventListener('change', function (ev) {
      var a = acaoDe(ev.target);
      if (!a) return;
      if (a.acao === 'filtro-vendedor') { estado.filtroVendedor = ev.target.value; render(); }
      if (a.acao === 'filtro-localidade') { estado.filtroLocalidade = ev.target.value; render(); }
      if (a.acao === 'data-de') { estado.de = ev.target.value; render(); }
      if (a.acao === 'data-ate') { estado.ate = ev.target.value; render(); }
    });

    raiz.addEventListener('change', function (ev) {
      if (ev.target.id !== 'arquivo-backup' || !ev.target.files || !ev.target.files[0]) return;
      var leitor = new FileReader();
      leitor.onload = function () { restaurarBackup(String(leitor.result)); };
      leitor.readAsText(ev.target.files[0]);
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && estado.modal) fecharModal();
    });
  }

  var timerParams = null;
  function agendarSalvarParams() {
    clearTimeout(timerParams);
    timerParams = setTimeout(function () { salvarParams(); }, 600);
  }

  function abrirLancamento(id) {
    var l = estado.lancamentos.filter(function (x) { return x.id === id; })[0];
    if (!l) return;
    if (estado.exemplo) {
      aviso('Isto é um exemplo. Toque em “Começar do zero” para usar seus dados.', 'erro');
      return;
    }
    abrirModal({ tipo: 'lancamento', dados: Object.assign({}, l) });
  }

  /* Ao salvar a primeira venda ainda em modo exemplo, transforma o
     vendedor escolhido num cadastro de verdade. */
  function garantirVendedorReal() {
    if (!estado.exemplo) return;
    var escolhido = estado.vendedores.filter(function (v) { return v.id === rascunho.vendedorId; })[0];
    var nome = escolhido ? escolhido.nome : 'Vendedor 1';
    limparExemplo();
    var novo = { id: novoId(), nome: nome, ativo: true, criadoEm: hoje() };
    estado.vendedores.push(novo);
    salvarVendedor(novo);
    rascunho.vendedorId = novo.id;
  }

  function confirmarVendedor() {
    var nome = (document.getElementById('m-nome').value || '').trim();
    if (!nome) return aviso('Informe o nome do vendedor.', 'erro');
    var ativoEl = document.getElementById('m-ativo');
    var dados = estado.modal.dados;
    limparExemplo();

    if (dados.id) {
      var v = estado.vendedores.filter(function (x) { return x.id === dados.id; })[0];
      if (v) {
        v.nome = nome;
        v.ativo = ativoEl ? ativoEl.checked : true;
        salvarVendedor(v);
      }
    } else {
      var novo = { id: novoId(), nome: nome, ativo: true, criadoEm: hoje() };
      estado.vendedores.push(novo);
      salvarVendedor(novo);
      rascunho.vendedorId = novo.id;
    }
    fecharModal();
    aviso('Vendedor salvo.');
  }

  function apagarVendedor(id) {
    var usados = estado.lancamentos.filter(function (l) { return l.vendedorId === id; }).length;
    if (usados) {
      aviso('Esse vendedor tem ' + usados + ' lançamentos. Marque como inativo.', 'erro');
      return;
    }
    estado.vendedores = estado.vendedores.filter(function (v) { return v.id !== id; });
    removerVendedor(id);
    fecharModal();
    aviso('Vendedor excluído.');
  }

  function confirmarLancamento(id) {
    var l = estado.lancamentos.filter(function (x) { return x.id === id; })[0];
    if (!l) return fecharModal();
    var bilhetes = Math.floor(Number(document.getElementById('m-bilhetes').value) || 0);
    if (!(bilhetes > 0)) return aviso('Informe os bilhetes vendidos.', 'erro');

    l.data = document.getElementById('m-data').value || l.data;
    var sel = document.getElementById('m-vendedor');
    if (sel && sel.value) {
      l.vendedorId = sel.value;
      var v = estado.vendedores.filter(function (x) { return x.id === sel.value; })[0];
      l.vendedorNome = v ? v.nome : l.vendedorNome;
    }
    l.bilhetes = bilhetes;
    l.valorBilhete = Number(document.getElementById('m-valor').value) || 0;
    l.obs = document.getElementById('m-obs').value || '';
    var recalcular = document.getElementById('m-recalcular');
    l.comissaoUnit = (recalcular && recalcular.checked)
      ? comissaoUnitaria(bilhetes, estado.params)
      : (Number(document.getElementById('m-unit').value) || 0);

    salvarLancamento(l);
    fecharModal();
    aviso('Lançamento atualizado.');
  }

  /* ---------------------------------------------------------
     Início
     --------------------------------------------------------- */

  function carregarDataJson() {
    return fetch('data.json')
      .then(function (r) { return r.json(); })
      .then(function (dados) {
        Local.ler = function() { return dados; };
        window.localStorage.setItem(CHAVE_LOCAL, JSON.stringify(dados));
        return dados;
      })
      .catch(function () { return null; });
  }

  function aplicarDadosLocais() {
    var d = Local.ler();
    if (d) {
      estado.params = d.params;
      estado.vendedores = d.vendedores;
      estado.lancamentos = d.lancamentos;
    }
    if (!estado.lancamentos.length && !estado.vendedores.length) {
      var ex = montarExemplo();
      estado.vendedores = ex.vendedores;
      estado.lancamentos = ex.lancamentos;
      estado.exemplo = true;
    }
  }

  function migrarParaNuvem() {
    var d = Local.ler();
    if (!d || (!d.lancamentos.length && !d.vendedores.length)) return;
    if (estado.lancamentos.length || estado.vendedores.length) return;
    if (d.lancamentos.length > 400) return;
    estado.params = d.params;
    estado.vendedores = d.vendedores;
    estado.lancamentos = d.lancamentos;
    Promise.all([Nuvem.gravarParams(d.params)]
      .concat(d.vendedores.map(Nuvem.gravarVendedor))
      .concat(d.lancamentos.map(Nuvem.gravarLancamento)))
      .then(function () { aviso('Dados deste aparelho enviados para a nuvem.'); })
      .catch(function () { /* segue com o que já está na tela */ });
  }

  function iniciar() {
    var localData = Local.ler();
    if (!localData || (!localData.lancamentos || !localData.lancamentos.length)) {
      carregarDataJson().then(function (dados) {
        if (dados) {
          estado.params = dados.params;
          estado.vendedores = dados.vendedores;
          estado.lancamentos = dados.lancamentos;
          ligarEventos();
          render();
        } else {
          aplicarDadosLocais();
          ligarEventos();
          render();
        }
        iniciarNuvem();
      });
    } else {
      aplicarDadosLocais();
      ligarEventos();
      render();
      iniciarNuvem();
    }
  }

  function iniciarNuvem() {
    Nuvem.iniciar(function (primeira) {
      if (primeira) {
        estado.backend = 'nuvem';
        estado.exemplo = false;
        // As assinaturas já substituíram o estado pelo que existe na nuvem.
        if (!estado.lancamentos.length && !estado.vendedores.length) {
          migrarParaNuvem();
        }
        if (!estado.lancamentos.length && !estado.vendedores.length) {
          var ex = montarExemplo();
          estado.vendedores = ex.vendedores;
          estado.lancamentos = ex.lancamentos;
          estado.exemplo = true;
        }
        render();
        return;
      }
      renderSeguro();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();
