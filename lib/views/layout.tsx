// ⚛️ The frame of every shop page (lib/site.ts and the customer forms, lib/next/shop-form.ts): the head tags Google and
// Facebook read (title, description, canonical, Open Graph, verification codes, icons), the shop's head pieces and its
// React frame (components/shop/chrome) around the page body — all drawn on the server into one finished HTML page.
// (owner, 2026-12-05: no React and no second copy of the page for the visitor's phone — smaller, faster pages)
import { renderHtml, Val } from '../react/render';
import * as $services_seo from '../services/seo';
import { esc, vcode } from '../util';
import { ShopBody, Logo, ASSET_V } from '../../components/shop/chrome/Chrome';
import { ShopHeadExtras, JsonLd, colors } from '../../components/shop/chrome/Head';
import type { ComponentProps, ReactNode } from 'react';
import type { PageOpts } from '../shop/router';
import type { Settings } from '../types';

function logo(settings: Settings) { return <Logo settings={settings} />; }

type HeadProps = { s: Settings; title: string; description?: string; keywords?: string; canonical?: string; image?: string; type?: string; noindex?: boolean };
function HeadTags({ s, title, description, keywords, canonical, image, type = 'website', noindex }: HeadProps) {
  const kw = keywords || s.seo_keywords || '';
  const desc = description || s.seo_description || s.tagline || '';
  const base = (s.site_url || '').replace(/\/+$/, '');
  const ogImage = image || (s.og_image_id ? `/media/${s.og_image_id}` : s.logo_id ? `/media/${s.logo_id}` : '');
  const abs = (u: string) => (u && u.startsWith('/') && base ? base + u : u);
  return (
    <>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title}</title>
      <meta name="description" content={desc} />
      {kw ? <meta name="keywords" content={kw} /> : null}
      {noindex ? <meta name="robots" content="noindex" /> : null}
      {canonical && base ? <link rel="canonical" href={`${base}${canonical}`} /> : null}
      <meta name="theme-color" content={colors(s).primary} />
      <meta property="og:type" content={type} /><meta property="og:title" content={title} /><meta property="og:description" content={desc} />
      <meta property="og:site_name" content={s.store_name} />{canonical && base ? <meta property="og:url" content={`${base}${canonical}`} /> : null}
      {ogImage ? <meta property="og:image" content={abs(ogImage)} /> : null}
      {/* the card X / Twitter, WhatsApp and Telegram show for a shared link */}
      <meta name="twitter:card" content={ogImage ? 'summary_large_image' : 'summary'} /><meta name="twitter:title" content={title} />{desc ? <meta name="twitter:description" content={desc} /> : null}
      {ogImage ? <meta name="twitter:image" content={abs(ogImage)} /> : null}
      {s.fb_domain_verification ? <meta name="facebook-domain-verification" content={vcode(s.fb_domain_verification)} /> : null}
      {s.google_site_verification ? <meta name="google-site-verification" content={vcode(s.google_site_verification)} /> : null}
      {s.bing_site_verification ? <meta name="msvalidate.01" content={vcode(s.bing_site_verification)} /> : null}
      {s.tiktok_domain_verification ? <meta name="tiktok-developers-site-verification" content={vcode(s.tiktok_domain_verification)} /> : null}
      {s.favicon_id ? <link rel="icon" href={`/media/${s.favicon_id}/t`} /> : <><link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png" /><link rel="icon" type="image/png" sizes="192x192" href="/brand/favicon-192.png" /></>}
      <link rel="apple-touch-icon" href={s.favicon_id ? `/media/${s.favicon_id}` : '/brand/apple-touch-icon.png'} />
    </>
  );
}

type ShopLayoutProps = PageOpts & { settings: Settings; title: string; body: ReactNode } & Partial<Pick<ComponentProps<typeof ShopBody>, 'categories' | 'pages' | 'popup'>>;
function shopLayout({ settings: s, title, description, keywords, body, q, active, canonical, image, jsonLd, jsonLdExtra, type, noindex, categories = [], pages = [], track = null, popup = null }: ShopLayoutProps) {
  const full = title ? `${title} | ${s.store_name}` : $services_seo.homeTitle(s);
  const bodyClass = ['shop', s.copy_protect === '1' ? 'protect' : '', s.copy_title === '1' ? 'copy-title' : '', `cols-${s.grid_cols || '4'}`, s.shop_glass === '1' ? 'glass' : ''].filter(Boolean).join(' ');
  const head = renderHtml(<>
    <HeadTags s={s} title={full} description={description} keywords={keywords} canonical={canonical} image={image} type={type} noindex={noindex} />
    <ShopHeadExtras settings={s} />
    <JsonLd data={[jsonLd, jsonLdExtra]} />
  </>);
  const page = renderHtml(<ShopBody settings={s} categories={categories} pages={pages} popup={popup} q={q || ''} active={active || ''} track={track}><Val v={body} /></ShopBody>);
  return `<!doctype html><html lang="bn"><head>${head}</head><body class="${esc(bodyClass)}">${page}</body></html>`;
}

export { shopLayout, logo, ASSET_V };
