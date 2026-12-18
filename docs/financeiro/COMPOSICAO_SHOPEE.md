# Financeiro V3 — composição, edição e governança (Shopee via API)

Documento vivo do projeto. Sem dados de clientes: exemplos são sintéticos.

## Mapa do que existe

| Camada | Onde | Papel |
|---|---|---|
| Extração | `shopee_fechamento_extracoes.snapshot_gz` | resposta da Shopee, imutável |
| Cálculo salvo | `shopee_fechamento_calculos` | custos congelados, ajustes e impressão (sha) do resultado |
| Motor | `services/shopee/fechamento/calculoFinanceiroShopee.js` | puro; versão 2.1 reproduz a 2.0 |
| Composição | `services/shopee/composicao/` | lê extração + motor; não grava e não chama a Shopee |
| Tela | `components/financeiro/mesa/composicao/` | lista, ficha, comparação, conferência |

## Decisões

1. **O motor não muda.** Recebeu apenas ganchos opcionais (`ganchos`). Sem eles, o resultado e o sha são idênticos aos anteriores.
2. **A ficha só explica o número em tela.** A tela envia o sha do resultado; se custos ou ajustes mudaram, a API responde 409 `RESULTADO_DIVERGENTE`.
3. **Escrow usa tarifas brutas.** Identidade: preço − cupom da loja − comissão − serviço − AMS − recarga − proteção − transação − processamento − cashback + saldo do frete − frete reverso = escrow. Incentivo da Shopee (bruto − líquido) é informativo: somá-lo de novo contaria duas vezes. Quando a venda foi cancelada, devolvida ou teve rebate, o preço que a Shopee usa no repasse difere da soma dos itens: a diferença vira o componente "Preço estornado ou ajustado pela Shopee" (`estorno_venda`). O que ainda não couber aparece como "Componente ainda não identificado".
4. **Afiliados = comissão AMS + taxa de serviço de afiliados** (regra 0 da lista de serviço). As duas já estão no repasse.
5. **Ausente não é zero.** Cada componente tem disponibilidade: disponível, zero confirmado, não coletado, não informado.
6. **Pedido com vários itens:** o repasse é dividido pela receita de cada item, como no fechamento; a soma volta ao pedido ao centavo. As parcelas são marcadas como rateadas.
7. **Nenhuma tabela nem consulta por pedido.** A extração é lida uma vez e fica em memória por 10 minutos (até 8.000 pedidos). Custos da base atual são relidos em toda consulta.

## Componentes

A lista oficial fica em `composicao/componentes.js`, com rótulo, campo da API, quem paga, papel (repasse, dedução, informativo, subtotal), natureza e se poderá ser ajustado.

Limitações da API: não há nome do afiliado nem datas de envio, entrega e conclusão na extração; `TO_RETURN` não separa devolução de mediação. A tela diz isso em vez de presumir.

## Rotas (somente leitura)

`POST /financeiro/:cliente/shopee/fechamento-api/composicao/{ficha|pedidos|produto|populacoes|verificacoes|comparar|conferir}`

Mesmas guardas do fechamento: autenticação, perfil, carteira estrita, conta do cliente. `FINANCEIRO_V3_COMPOSICAO=false` desliga a camada; a tela volta sozinha à lista e à expansão anteriores.

## Desempenho medido (dados sintéticos, máquina local)

| Pedidos | Motor | Índice | Filtro | Ficha |
|---|---|---|---|---|
| 1.000 | 51 ms | 49 ms | — | — |
| 10.000 | 349 ms | 225 ms | 24 ms | 3 ms |
| 50.000 | 1.473 ms | 1.050 ms | 108 ms | 3 ms |

## Fases

| Fase | Conteúdo | Situação |
|---|---|---|
| A | Composição por produto e pedido, ficha, memória, linha do tempo, evidências, comparação, conferência sem gravação, populações, integridade | esta entrega |
| B | Comprovante, conferências salvas, contestações | pendente |
| C | Edição integrada e em lote, dependências, original × ajustado | motor pronto, sem rota |
| D | Versões ajustadas, Biblioteca, Excel e apresentação | pendente |
| E | Histórico administrativo e permissões | pendente |

## Critérios de aceite da fase A

- 89,55 de receita e 49,79 de repasse com custo 45 e imposto 6,81 → LC −2,02 e MC −2,26%.
- A mesma venda sem afiliado e com proteção de frete → repasse 58,73 e LC 6,92; a diferença de 8,94 = 8,27 + 1,16 − 0,49, sem resíduo.
- Conta manual de 8,86 × −2,02: diferença de 10,88 explicada.
- Soma dos produtos = soma dos pedidos = LC do fechamento.
- Cálculos já salvos reproduzem o mesmo sha.

## Testes

`server/tests/shopeeComposicao*.test.js`, `composicao.test.jsx` e, no navegador, `node Portal/financeiro-composicao-shopee.test.js`.

## Reversão

`FINANCEIRO_V3_COMPOSICAO=false` na API, ou reverter o PR. Não há migration nem dado gravado.
