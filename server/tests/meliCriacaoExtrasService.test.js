// server/tests/meliCriacaoExtrasService.test.js
// Margem, promoção e custo na Base da tela de upagem (sem rede / sem PG).
const assert = require("assert");
const extras = require("../services/meliAnuncios/meliCriacaoExtrasService");

const ATRIBUTOS_CAIXA = [
  { id: "SELLER_PACKAGE_HEIGHT", value_name: "10 cm" },
  { id: "SELLER_PACKAGE_WIDTH", value_name: "20 cm" },
  { id: "SELLER_PACKAGE_LENGTH", value_name: "30 cm" },
  { id: "SELLER_PACKAGE_WEIGHT", value_name: "0,5 kg" },
];

function fakeDb(rows) {
  return { query: async () => ({ rows }) };
}

(async () => {
  // 1) Medidas da embalagem em cm/g.
  assert.strictEqual(extras.dimensoesDaEmbalagem(ATRIBUTOS_CAIXA), "10x20x30,500");
  assert.strictEqual(extras.dimensoesDaEmbalagem(ATRIBUTOS_CAIXA.slice(1)), null);
  console.log("ok — medidas da embalagem");

  // 2) Margem: comissão e frete cotados em cada preço; comprador também paga
  //    (list_cost com free_shipping=false), inclusive abaixo de 79.
  {
    const urls = [];
    const mlFetch = async (_c, url) => {
      urls.push(url);
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const preco = Number(new URL("http://x" + url).searchParams.get("price"));
        return { ok: true, status: 200, data: { listing_type_id: "gold_special", sale_fee_amount: Math.round(preco * 0.14 * 100) / 100 + (preco < 79 ? 6.75 : 0), sale_fee_details: { percentage_fee: 14, fixed_fee: preco < 79 ? 6.75 : 0 } } };
      }
      if (url.includes("/shipping_options/free")) {
        const u = new URL("http://x" + url);
        const gratis = u.searchParams.get("free_shipping") === "true";
        return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: gratis ? 22.5 : 5.5 } } } };
      }
      throw new Error("inesperado " + url);
    };
    const r = await extras.cotarMargem({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "gold_special", frete: "comprador",
      atributos: ATRIBUTOS_CAIXA, custo: 20, aliquota: 0.1, taxaFixa: 1, precos: [50, 100, 100],
    }, { mlFetch, db: fakeDb([{ logistic_type: "fulfillment" }, { logistic_type: "xd_drop_off" }]) });
    assert.deepStrictEqual(r.faltando, []);
    assert.strictEqual(r.resultados.length, 2, "preço repetido cotado uma vez");
    const [a, b] = r.resultados;
    assert.strictEqual(a.frete, 5.5, "comprador paga o envio e o vendedor paga o list_cost (não 0)");
    assert.strictEqual(a.freteGratis, false);
    // 50 - 5 (imposto) - 13.75 (comissão) - 5.5 (frete) - 1 - 20 = 4.75
    assert.strictEqual(a.lucro, 4.75);
    assert.strictEqual(a.margemPct, 9.5);
    assert.strictEqual(b.freteGratis, true, "a partir de 79 o frete grátis é obrigatório");
    assert.strictEqual(b.frete, 22.5);
    // 100 - 10 - 14 - 22.5 - 1 - 20 = 32.5
    assert.strictEqual(b.lucro, 32.5);
    assert.ok(urls.some((u) => u.includes("logistic_type=xd_drop_off")), "logística da conta, fora Full");
    assert.ok(urls.some((u) => u.includes("/sites/MLB/listing_prices") && u.includes("logistic_type=xd_drop_off") && u.includes("shipping_mode=me2")), "comissão com logística e me2");
    assert.ok(urls.some((u) => u.includes("/shipping_options/free") && u.includes("item_price=50") && u.includes("free_shipping=false")), "cota o frete do comprador");
    assert.ok(urls.some((u) => u.includes("/shipping_options/free") && u.includes("item_price=100") && u.includes("free_shipping=true")), "frete grátis obrigatório");
    console.log("ok — margem com comissão e frete do ML");
  }

  // 3) Frete grátis sem medidas: diz o que falta, sem inventar número.
  {
    const mlFetch = async (_c, url) => {
      if (url.startsWith("/sites/MLB/listing_prices")) {
        return { ok: true, status: 200, data: { sale_fee_amount: 7, sale_fee_details: { percentage_fee: 10, fixed_fee: 1 } } };
      }
      throw new Error("não devia cotar frete");
    };
    const r = await extras.cotarMargem({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "gold_pro", frete: "gratis",
      atributos: [], custo: 20, aliquota: 0.1, precos: [60],
    }, { mlFetch, db: fakeDb([]) });
    assert.ok(r.faltando.includes("medidas_embalagem"));
    assert.strictEqual(r.resultados[0].comissao, 7);
    assert.strictEqual(r.resultados[0].frete, null);
    assert.ok(r.resultados[0].motivos.includes("medidas_embalagem"));
    assert.strictEqual(r.resultados[0].margemPct, null);
    // Tipo fora de Clássico/Premium nem cota.
    const outro = await extras.cotarMargem({ clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "free", precos: [60] }, { mlFetch, db: fakeDb([]) });
    assert.ok(outro.faltando.includes("tipo_anuncio"));
    assert.strictEqual(outro.resultados.length, 0);
    console.log("ok — margem sem medidas não inventa frete");
  }

  // 4) Promoções: só as de preço do vendedor, rodando ou agendadas.
  {
    const r = await extras.promocoesDaConta({ clienteId: 1, mlUserId: "99" }, {
      paginarSellerPromotions: async () => ({ ok: true, resultados: [
        { id: "A", type: "SELLER_CAMPAIGN", status: "started", name: "Campanha" },
        { id: "B", type: "DEAL", status: "pending" },
        { id: "C", type: "DEAL", status: "finished" },
        { id: "D", type: "MARKETPLACE_CAMPAIGN", status: "started" },
      ] }),
    });
    assert.deepStrictEqual(r.promocoes.map((p) => p.id), ["A", "B"]);
    console.log("ok — promoções da conta");
  }

  // 5) Promoção depois de publicar: mesmo desconto % nas variações; anúncio
  //    novo que ainda não é candidato fica "aguardando".
  {
    assert.strictEqual(extras.precoPromocaoDoItem({ preco: 90 }, 100, 100), 90);
    assert.strictEqual(extras.precoPromocaoDoItem({ preco: 90 }, 120, 100), 108);
    const chamadas = [];
    const r = await extras.aplicarPromocaoNosItens({
      clienteId: 1, mlUserId: "99", promocao: { id: "P1", preco: 90 }, precoBase: 100,
      itens: [{ item_id: "MLB1", preco: 100 }, { item_id: "MLB2", preco: 120 }, { item_id: "MLB3", preco: 80 }],
    }, {
      aplicarPromocao: async (a) => {
        chamadas.push([a.itemId, a.precoNovo]);
        if (a.itemId === "MLB2") return { ok: false, codigo: "PROMOCAO_NAO_ENCONTRADA", motivo: "x" };
        return { ok: true };
      },
    });
    assert.deepStrictEqual(chamadas, [["MLB1", 90], ["MLB2", 108], ["MLB3", 72]]);
    assert.deepStrictEqual(r.map((x) => x.status), ["ok", "aguardando", "ok"]);
    console.log("ok — promoção após publicar");
  }

  // 6) Custo na Base: um upsert por MLB novo; sem Base ou sem custo, nada.
  {
    const ups = [];
    const baseCustos = {
      resolverBaseVinculada: async () => ({ id: 5, slug: "base-x", nome: "Base X" }),
      upsertCustoBase: async (a) => { ups.push(a); return { acao: "criado" }; },
    };
    const r = await extras.salvarCustoNaBase({
      clienteSlug: "loja", itens: [{ item_id: "mlb1" }, { item_id: "MLB2", rotulo: "Azul" }], custo: 30, aliquota: 0.1, taxaFixa: 2, nome: "Camiseta",
    }, { baseCustos });
    assert.strictEqual(r.salvo, true);
    assert.deepStrictEqual(ups.map((u) => u.produtoIdNorm), ["MLB1", "MLB2"]);
    assert.deepStrictEqual(ups[0].impostoPercentualOpt, { tem: true, numero: 0.1 });
    assert.strictEqual(ups[0].marketplace, "meli");
    assert.strictEqual(ups[1].variacaoNome, "Azul");
    const semBase = await extras.salvarCustoNaBase({ clienteSlug: "loja", itens: [{ item_id: "MLB1" }], custo: 30 }, {
      baseCustos: { resolverBaseVinculada: async () => null, upsertCustoBase: async () => { throw new Error("não"); } },
    });
    assert.strictEqual(semBase.motivo, "sem_base");
    const semCusto = await extras.salvarCustoNaBase({ clienteSlug: "loja", itens: [{ item_id: "MLB1" }] }, { baseCustos });
    assert.strictEqual(semCusto.motivo, "sem_custo");
    console.log("ok — custo dos anúncios novos na Base");
  }

  // 7) Opções de venda: comissão Clássico/Premium, frete grátis cotado, comprador
  //    bloqueado a partir de 79 (nem cota), embalagem e logística na resposta.
  {
    const chamadas = [];
    const mlFetch = async (_c, url, opts = {}) => {
      chamadas.push({ url, method: opts && opts.method });
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        const tipo = u.searchParams.get("listing_type_id");
        if (tipo === "gold_pro") {
          return { ok: true, status: 200, data: { listing_type_id: "gold_pro", sale_fee_amount: Math.round(preco * 0.17 * 100) / 100, sale_fee_details: { percentage_fee: 17, fixed_fee: 0 } } };
        }
        return { ok: true, status: 200, data: { listing_type_id: "gold_special", sale_fee_amount: Math.round(preco * 0.12 * 100) / 100, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } } };
      }
      if (url.includes("/shipping_options/free")) {
        const u = new URL("http://x" + url);
        assert.strictEqual(u.searchParams.get("listing_type_id"), "gold_special", "frete cota no tipo escolhido (padrão)");
        return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 21.9 } } } };
      }
      throw new Error("inesperado " + url);
    };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", condicao: "new", atributos: ATRIBUTOS_CAIXA, preco: 95, listingTypeId: "gold_special",
    }, { mlFetch, db: fakeDb([{ logistic_type: "xd_drop_off" }]) });
    assert.deepStrictEqual(r.faltando, []);
    assert.deepStrictEqual(r.tipos.gold_special, { comissao: 11.4, comissaoPct: 12, comissaoFixa: 0, motivo: null });
    assert.deepStrictEqual(r.tipos.gold_pro, { comissao: 16.15, comissaoPct: 17, comissaoFixa: 0, motivo: null });
    const urlsComissao = chamadas.map((c) => c.url).filter((u) => u.startsWith("/sites/MLB/listing_prices"));
    assert.ok(urlsComissao.some((u) => u.includes("listing_type_id=gold_special")));
    assert.ok(urlsComissao.some((u) => u.includes("listing_type_id=gold_pro")));
    assert.ok(urlsComissao.every((u) => u.includes("logistic_type=xd_drop_off") && u.includes("shipping_mode=me2")));
    assert.deepStrictEqual(r.frete.gratis, { frete: 21.9, freteSemDesconto: null, descontoFretePct: null, motivo: null });
    assert.deepStrictEqual(r.frete.comprador, {
      frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: null,
      bloqueio: "O Mercado Livre exige frete grátis neste anúncio (a partir de R$ 79 é obrigatório).",
    });
    assert.ok(chamadas.some((c) => c.url.includes("free_shipping=true")));
    assert.ok(!chamadas.some((c) => c.url.includes("free_shipping=false")), "bloqueado não cota a opção comprador");
    assert.deepStrictEqual(r.embalagem, { alturaCm: 10, larguraCm: 20, comprimentoCm: 30, pesoG: 500 });
    assert.strictEqual(r.logistica, "xd_drop_off");
    assert.strictEqual(r.limiteFreteGratis, 79);
    console.log("ok — opções de venda com preço");
  }

  // 8) Opções sem medidas: as duas opções ficam sem cotação e com motivo.
  {
    const urls = [];
    const mlFetch = async (_c, url) => {
      urls.push(url);
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        return { ok: true, status: 200, data: { listing_type_id: u.searchParams.get("listing_type_id"), sale_fee_amount: Math.round(preco * 0.12 * 100) / 100, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } } };
      }
      throw new Error("não devia cotar frete");
    };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: [], preco: 50,
    }, { mlFetch, db: fakeDb([]) });
    assert.deepStrictEqual(r.frete.gratis, { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "medidas_embalagem" });
    assert.deepStrictEqual(r.frete.comprador, { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "medidas_embalagem", bloqueio: null });
    assert.ok(r.faltando.includes("medidas_embalagem"));
    assert.deepStrictEqual(r.embalagem, { alturaCm: null, larguraCm: null, comprimentoCm: null, pesoG: null });
    assert.ok(!urls.some((u) => u.includes("/shipping_options/free")));
    console.log("ok — opções sem medidas não inventam frete");
  }

  // 9) Opções sem preço: cota com preço de referência só para o % e diz que falta preço.
  {
    const urls = [];
    const mlFetch = async (_c, url) => {
      urls.push(url);
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        return { ok: true, status: 200, data: { listing_type_id: u.searchParams.get("listing_type_id"), sale_fee_amount: Math.round(preco * 0.12 * 100) / 100, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } } };
      }
      if (url.includes("/shipping_options/free")) {
        return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 20 } } } };
      }
      throw new Error("inesperado " + url);
    };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA,
    }, { mlFetch, db: fakeDb([]) });
    const urlsComissao = urls.filter((u) => u.startsWith("/sites/MLB/listing_prices"));
    assert.ok(urlsComissao.length > 0);
    assert.ok(urlsComissao.every((u) => u.includes("price=100")));
    assert.ok(r.faltando.includes("preco"));
    assert.strictEqual(r.tipos.gold_special.comissao, null);
    assert.strictEqual(r.tipos.gold_special.comissaoPct, 12);
    assert.strictEqual(r.tipos.gold_special.comissaoFixa, null);
    assert.strictEqual(r.tipos.gold_special.motivo, null);
    assert.deepStrictEqual(r.frete.gratis, { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "preco" });
    assert.deepStrictEqual(r.frete.comprador, { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "preco", bloqueio: null });
    assert.ok(!urls.some((u) => u.includes("/shipping_options/free")));
    console.log("ok — opções sem preço usam preço de referência no %");
  }

  // 10) Opções sem categoria: nenhuma chamada ao ML; valores null.
  {
    let chamou = false;
    const mlFetch = async () => { chamou = true; throw new Error("não devia chamar o ML"); };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "", atributos: ATRIBUTOS_CAIXA, preco: 95,
    }, { mlFetch, db: fakeDb([]) });
    assert.strictEqual(chamou, false);
    assert.ok(r.faltando.includes("categoria"));
    assert.strictEqual(r.tipos.gold_special.comissao, null);
    assert.strictEqual(r.tipos.gold_special.comissaoPct, null);
    assert.strictEqual(r.tipos.gold_special.comissaoFixa, null);
    assert.strictEqual(r.tipos.gold_pro.comissao, null);
    assert.strictEqual(r.tipos.gold_pro.comissaoPct, null);
    assert.deepStrictEqual(r.frete.gratis, { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "sem_dados" });
    assert.strictEqual(r.frete.comprador.frete, null);
    assert.strictEqual(r.frete.comprador.motivo, "sem_dados");
    assert.strictEqual(r.logistica, null);
    console.log("ok — opções sem categoria não chamam o ML");
  }

  // 11) Opções de venda só leem: todas as chamadas ao ML são GET.
  {
    const metodos = [];
    const mlFetch = async (_c, url, opts = {}) => {
      metodos.push(opts && opts.method);
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        return { ok: true, status: 200, data: { listing_type_id: u.searchParams.get("listing_type_id"), sale_fee_amount: Math.round(preco * 0.12 * 100) / 100, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } } };
      }
      return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 20 } } } };
    };
    await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA, preco: 50, listingTypeId: "gold_pro",
    }, { mlFetch, db: fakeDb([]) });
    assert.ok(metodos.length >= 3);
    assert.ok(metodos.every((m) => m === undefined || m === null || m === "GET"));
    console.log("ok — opções de venda só fazem GET");
  }

  // 12) Frete nas duas opções: desconto do ML válido (tolerância 0,02),
  //     desconto que não fecha fica null, e o frete segue o tipo escolhido.
  {
    const chamadasFrete = [];
    const mlFetch = async (_c, url) => {
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        const tipo = u.searchParams.get("listing_type_id");
        const pct = tipo === "gold_pro" ? 17 : 12;
        return { ok: true, status: 200, data: { listing_type_id: tipo, sale_fee_amount: Math.round(preco * pct) / 100, sale_fee_details: { percentage_fee: pct, fixed_fee: 0 } } };
      }
      const u = new URL("http://x" + url);
      chamadasFrete.push(u);
      if (u.searchParams.get("free_shipping") === "true") {
        return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 20.45, discount: { rate: 0.5, promoted_amount: 40.9 } } } } };
      }
      // desconto que não fecha com este list_cost: não pode aparecer
      return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 5.5, discount: { rate: 0.5, promoted_amount: 40.9 } } } } };
    };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA, preco: 50, listingTypeId: "gold_pro",
    }, { mlFetch, db: fakeDb([]) });
    assert.deepStrictEqual(r.frete.gratis, { frete: 20.45, freteSemDesconto: 40.9, descontoFretePct: 50, motivo: null });
    assert.deepStrictEqual(r.frete.comprador, { frete: 5.5, freteSemDesconto: null, descontoFretePct: null, motivo: null, bloqueio: null });
    assert.strictEqual(chamadasFrete.length, 2);
    assert.ok(chamadasFrete.every((u) => u.searchParams.get("listing_type_id") === "gold_pro"), "frete cota no tipo escolhido");
    assert.ok(chamadasFrete.some((u) => u.searchParams.get("free_shipping") === "true"));
    assert.ok(chamadasFrete.some((u) => u.searchParams.get("free_shipping") === "false"));

    // desconto fora da tolerância (|20,45 - 20,50| = 0,05 > 0,02) fica null/null
    const semDesconto = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA, preco: 50, listingTypeId: "gold_pro",
    }, {
      mlFetch: async (_c, url) => {
        if (url.startsWith("/sites/MLB/listing_prices")) {
          const u = new URL("http://x" + url);
          const preco = Number(u.searchParams.get("price"));
          return { ok: true, status: 200, data: { listing_type_id: u.searchParams.get("listing_type_id"), sale_fee_amount: Math.round(preco * 12) / 100, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } } };
        }
        const u = new URL("http://x" + url);
        if (u.searchParams.get("free_shipping") === "true") {
          return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 20.5, discount: { rate: 0.5, promoted_amount: 40.9 } } } } };
        }
        return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 5.5 } } } };
      },
      db: fakeDb([]),
    });
    assert.strictEqual(semDesconto.frete.gratis.frete, 20.5);
    assert.strictEqual(semDesconto.frete.gratis.freteSemDesconto, null);
    assert.strictEqual(semDesconto.frete.gratis.descontoFretePct, null);
    console.log("ok — frete grátis/comprador com desconto válido e inválido");
  }

  // 13) listing_prices em array: escolhe o tipo pedido (não o primeiro);
  //     comissão que não fecha vira null + motivo.
  {
    const mlFetch = async (_c, url) => {
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        const tipo = u.searchParams.get("listing_type_id");
        const especial = { listing_type_id: "gold_special", sale_fee_amount: Math.round(preco * 12) / 100, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } };
        const pro = { listing_type_id: "gold_pro", sale_fee_amount: Math.round(preco * 17) / 100, sale_fee_details: { percentage_fee: 17, fixed_fee: 0 } };
        return { ok: true, status: 200, data: tipo === "gold_pro" ? [especial, pro] : [pro, especial] };
      }
      return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 5.5 } } } };
    };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA, preco: 100,
    }, { mlFetch, db: fakeDb([]) });
    assert.deepStrictEqual(r.tipos.gold_special, { comissao: 12, comissaoPct: 12, comissaoFixa: 0, motivo: null });
    assert.deepStrictEqual(r.tipos.gold_pro, { comissao: 17, comissaoPct: 17, comissaoFixa: 0, motivo: null });

    const naoFecha = async (_c, url) => {
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        if (u.searchParams.get("listing_type_id") === "gold_pro") {
          return { ok: true, status: 200, data: { listing_type_id: "gold_pro", sale_fee_amount: 99, sale_fee_details: { percentage_fee: 17, fixed_fee: 0 } } };
        }
        return { ok: true, status: 200, data: { listing_type_id: "gold_special", sale_fee_amount: 12, sale_fee_details: { percentage_fee: 12, fixed_fee: 0 } } };
      }
      return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 5.5 } } } };
    };
    const r2 = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA, preco: 100,
    }, { mlFetch: naoFecha, db: fakeDb([]) });
    assert.deepStrictEqual(r2.tipos.gold_pro, { comissao: null, comissaoPct: null, comissaoFixa: null, motivo: "ml_resposta_incompleta" });
    assert.strictEqual(r2.tipos.gold_special.comissao, 12);
    console.log("ok — comissão em array escolhe o tipo e só vale se fecha a conta");
  }

  // 14) listing_prices em array sem o tipo pedido: não usa o primeiro como
  //     se fosse o tipo pedido (comissão null + ml_resposta_incompleta).
  {
    const mlFetch = async (_c, url) => {
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const u = new URL("http://x" + url);
        const preco = Number(u.searchParams.get("price"));
        return {
          ok: true, status: 200,
          data: [{ listing_type_id: "gold_pro", sale_fee_amount: Math.round(preco * 0.17 * 100) / 100, sale_fee_details: { percentage_fee: 17, fixed_fee: 0 } }],
        };
      }
      return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 5.5 } } } };
    };
    const r = await extras.cotarOpcoesVenda({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", atributos: ATRIBUTOS_CAIXA, preco: 100,
    }, { mlFetch, db: fakeDb([]) });
    assert.deepStrictEqual(r.tipos.gold_special, { comissao: null, comissaoPct: null, comissaoFixa: null, motivo: "ml_resposta_incompleta" });
    assert.strictEqual(r.tipos.gold_pro.comissao, 17);

    const margem = await extras.cotarMargem({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "gold_special",
      atributos: ATRIBUTOS_CAIXA, custo: 20, aliquota: 0.1, precos: [100],
    }, { mlFetch, db: fakeDb([]) });
    assert.strictEqual(margem.resultados[0].comissao, null);
    assert.ok(margem.resultados[0].motivos.includes("ml_resposta_incompleta"));
    console.log("ok — array sem o tipo pedido não usa outro tipo como fallback");
  }

  console.log("\nTodos os testes de meliCriacaoExtrasService passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
