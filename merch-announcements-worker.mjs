const shopUrl = 'https://hourclan.com/Shop';
const merchChannel = '1584041673422405816';
const previouslyListed = new Set(['black-widow','birthday-tee']);
const cardSelector = '#merch-shop a.product-card';

async function readProducts(assets) {
  const response = await assets.fetch('https://assets.local/Shop');
  if (!response.ok) throw new Error('Shop catalog unavailable');
  const products = [];
  let product;
  await new HTMLRewriter()
    .on(cardSelector,{
      element(card) {
        const url = new URL(card.getAttribute('href') ?? '',shopUrl);
        const slug = url.searchParams.get('product');
        product = url.origin===new URL(shopUrl).origin && /^[a-z0-9-]+$/.test(slug ?? '')
          ? {slug,title:'',price:'',image:null}
          : undefined;
        if (product) products.push(product);
        card.onEndTag(()=>{ product = undefined; });
      }
    })
    .on(cardSelector+' h2',{text(chunk) { if (product) product.title += chunk.text; }})
    .on(cardSelector+' .price',{text(chunk) { if (product) product.price += chunk.text; }})
    .on(cardSelector+' img.product-photo',{
      element(image) {
        const source = image.getAttribute('src');
        if (!product || product.image || !source) return;
        const url = new URL(source,shopUrl);
        if (url.protocol==='https:') product.image=url.href;
      }
    })
    .transform(response).arrayBuffer();
  return products;
}

export class MerchAnnouncements {
  constructor(state,env) {
    this.storage = state.storage;
    this.env = env;
  }

  async fetch(request) {
    if (request.method!=='POST') return new Response(null,{status:405});
    this.active ??= this.announce().finally(()=>{ this.active = undefined; });
    try {
      await this.active;
      return new Response(null,{status:204});
    } catch {
      // The webhook URL is a credential, including in fetch errors.
      return new Response(null,{status:502});
    }
  }

  async announce() {
    const products = await readProducts(this.env.ASSETS);
    const webhook = new URL(this.env.DISCORD_MERCH_WEBHOOK);
    if (webhook.origin!=='https://discord.com' || !/^\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook.pathname)) {
      throw new Error('Invalid merch webhook');
    }
    let delivered = 0;
    for (const {slug,title,price,image} of products) {
      if (!title.trim() || previouslyListed.has(slug) || await this.storage.get('sent:'+slug)) continue;
      if (!delivered) {
        const info = await fetch(webhook,{signal:AbortSignal.timeout(8000)});
        if (!info.ok || (await info.json()).channel_id!==merchChannel) throw new Error('Wrong merch webhook channel');
        webhook.searchParams.set('wait','true');
      }
      const url = new URL(shopUrl);
      url.searchParams.set('product',slug);
      const response = await fetch(webhook,{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(8000),
        body:JSON.stringify({
          content:'🛍️ **New in the HOUR Clan Shop**',
          allowed_mentions:{parse:[]},
          embeds:[{
            title:title.trim().slice(0,256),
            url:url.href,
            description:price.trim().slice(0,200) || 'View product details in the Merch Shop.',
            ...(image ? {image:{url:image}} : {})
          }]
        })
      });
      if (!response.ok) throw new Error('Discord rejected merch announcement');
      const message = await response.json();
      await this.storage.put('sent:'+slug,message.id);
      if (++delivered===5) break;
    }
  }
}
