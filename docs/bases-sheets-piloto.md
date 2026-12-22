# Piloto de custos pelo Google Sheets

A comparação é manual, sem agendamento ou escrita no Google. O backend lê a aba indicada, resolve apenas itens existentes na consulta e devolve a mesma estrutura de prévia usada pelo assistente. A seleção começa vazia. A confirmação usa o upsert existente, item por item. Não há transação do lote nem proteção contra alterações concorrentes entre a leitura e a gravação. Homologar em uma base de teste isolada sem outros editores.

## Configuração de homologação

1. Ative a Google Sheets API no projeto de teste. Use uma conta de serviço dedicada com acesso de leitor somente às planilhas necessárias.
2. Defina o segredo BASES_SHEETS_CREDENCIAIS no servidor com o JSON da conta de serviço. Não grave credenciais no repositório ou no Portal.
3. Defina BASES_SHEETS_FONTES no servidor com um objeto JSON indexado pelo ID interno da base. Substitua todos os dados fictícios abaixo. Os nomes dos campos apontam para os títulos da primeira linha.

```json
{
  "101": {"slug":"demo_ml","marketplace":"meli","planilha":"ID_DE_TESTE","aba":"Custos","id":"MLB","custo":"Fábrica","embalagem":"Embalagem"},
  "102": {"slug":"demo_shopee","marketplace":"shopee","planilha":"ID_DE_TESTE","aba":"Shopee","id":"Item","id_model":"Modelo","custo":"Custo"},
  "103": {"slug":"demo_tiktok","marketplace":"tiktok","planilha":"ID_DE_TESTE","aba":"TikTok","sku_id":"ID SKU","custo":"Custo"}
}
```

Como alternativa aos campos de identidade, use "sku" com o nome da coluna do SKU textual. Exige correspondência exata e única no cadastro. Formate identificadores como texto antes de inserir. A coluna embalagem é opcional e soma um valor por item. Use valores monetários com até duas casas e sem separador de milhar. Aba dedicada de até 10 mil linhas de dados, colunas A a AZ, resposta limitada a 8 MB. O usuário autorizado a consultar a base poderá ver as propostas de custo dessa fonte.

4. Abra Bases, escolha a conta, selecione Atualizar com assistente e Comparar com Google Sheets. Confira pendências, selecione só um produto e compare o antes e o depois no Portal e nas telas consumidoras. Verifique também que um gestor sem carteira não acessa a fonte e que o upload local continua funcionando.
5. Para desativar, remova a entrada da base e reinicie o servidor. Isso não reverte custos já confirmados. Faça backup antes do teste.

Testes locais com Node: `node --test tests/bases-*.test.cjs`.
