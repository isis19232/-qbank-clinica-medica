# Bilhete Premiado — controle de vendas

App para iPhone e iPad que substitui a planilha `vendas_bilhetes_bjs.xlsx`:
lançamento diário de bilhetes vendidos, cálculo automático de comissão,
faturamento e lucro, e resumo por vendedor.

## O que ele faz

| Planilha | App |
|---|---|
| Aba **Controle de Bilhetes** | Abas **Lançar** e **Vendas** |
| Aba **Resumo por Vendedor** | Aba **Vendedores** (com Total Geral) |
| Bloco **PARÂMETROS** | Aba **Ajustes** |
| Fórmulas em amarelo/azul | Cálculo automático na hora de lançar |

Além da planilha: filtro por período, gráfico de lucro × comissões,
cadastro de vendedores, exportação em CSV (abre no Excel), backup em JSON
e funcionamento sem internet.

## Regras de cálculo

São exatamente as da planilha:

```
comissão por bilhete = bilhetes >= limite ? comissão alta : comissão baixa
comissão total       = bilhetes × comissão por bilhete
faturamento          = bilhetes × valor do bilhete
lucro da empresa     = faturamento − comissão total
```

Padrões iniciais: bilhete R$ 2,50; comissão R$ 1,00 abaixo do limite e
R$ 1,20 a partir dele; limite de 50 bilhetes. Tudo editável em **Ajustes**.

Diferença proposital em relação à planilha: cada lançamento guarda o valor
do bilhete e a comissão usados no dia. Mudar um parâmetro hoje **não**
reescreve o histórico — na planilha, mudar `B5` alterava todos os meses
anteriores. Ao editar um lançamento existe a opção "Recalcular a comissão
pelos parâmetros atuais".

Se já houver lançamento do mesmo vendedor na mesma data, o app pergunta se
é para somar (a faixa de comissão é recalculada pelo total do dia) ou
registrar em separado.

## Onde os dados ficam

- **Como artefato do Claude**: na nuvem da conta. O mesmo endereço aberto
  no iPhone e no iPad mostra os mesmos lançamentos. Indicador "Sincronizado".
- **Como site/PWA**: no armazenamento do próprio navegador, um aparelho por
  vez. Indicador "Neste aparelho". Use **Backup completo (JSON)** com
  regularidade.

Ao abrir sem nenhum dado, o app mostra um conjunto de exemplo (nada é
gravado) para dar para ver como fica. "Começar do zero" limpa.

## Rodar localmente

Não tem build nem dependências — é HTML, CSS e JavaScript puros.

```bash
cd apps/vendas-bilhetes
python3 -m http.server 8080
# abra http://localhost:8080
```

Precisa ser servido por HTTP (não `file://`) para o service worker e o
modo offline funcionarem.

## Instalar no iPhone / iPad

1. Abra o endereço no Safari.
2. Toque em Compartilhar.
3. "Adicionar à Tela de Início".

Abre em tela cheia, com ícone próprio e funcionando sem internet.

## Publicar

Qualquer hospedagem de arquivos estáticos serve (GitHub Pages, Vercel,
Netlify): basta subir a pasta inteira.

## Versão de arquivo único

```bash
node build-artifact.mjs   # gera dist/bilhete-premiado.html
```

Junta `styles.css` e `app.js` num HTML só, usado para publicar como
artefato do Claude. O código-fonte é o mesmo — edite sempre `styles.css`
e `app.js` e rode o build de novo.

## Arquivos

```
index.html            invólucro PWA (meta tags, manifesto, service worker)
styles.css            design tokens, temas claro/escuro, layout responsivo
app.js                estado, cálculos, telas e armazenamento
manifest.webmanifest  nome, ícones e cores do app instalado
sw.js                 cache para uso offline
icons/                ícones 192, 512, maskable e apple-touch
build-artifact.mjs    gera a versão de arquivo único
```
