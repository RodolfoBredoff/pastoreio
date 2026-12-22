#!/usr/bin/env node
// Conferência de layout do portal num navegador de verdade (Req. 1.6). Opcional: não roda no
// `npm test` nem no CI. O jsdom dos testes não calcula layout, então rolagem horizontal, diálogo fora
// da tela e menu inferior escondido só aparecem aqui.
//
// Uso (a partir de visitantes/):
//   node web/scripts/check-layout.mjs <url> [--path /login]... [--viewport 360x740:mobile]... \
//     [--open "Novo visitante"]... [--shots <pasta>]
//
// - <url>: origem do portal, por exemplo https://visitantes.skillia.click ou http://localhost:4173.
// - --path: páginas a abrir (padrão: /login). Repita a opção para várias.
// - --viewport: LARGURAxALTURA, com ":mobile" para emular celular (toque e meta viewport).
//   Padrão: 360x740:mobile e 1366x768.
// - --open: texto de um botão que abre um diálogo. Em cada página onde o botão existir, o script
//   toca nele (ou clica, no desktop), confere o diálogo e fecha com Esc.
// - --shots: pasta para as capturas de tela (uma por página, viewport e diálogo).
// - CHECK_LAYOUT_EMAIL e CHECK_LAYOUT_PASSWORD (variáveis de ambiente): se definidas, o script entra
//   pelo /login antes de abrir as páginas. A senha não é impressa.
// - CHROME_PATH: caminho de um Chrome instalado (obrigatório com puppeteer-core).
//
// O Puppeteer não é dependência do repositório. O script procura `puppeteer` (ou `puppeteer-core`)
// primeiro na pasta atual e depois perto do script. Por exemplo:
//   cd "$(mktemp -d)" && npm i puppeteer && node <repo>/visitantes/web/scripts/check-layout.mjs <url>
//
// Em cada página e viewport (L × A configurados), falha se:
// - `document.documentElement.scrollWidth` passar de L (rolagem horizontal da página), ou `innerWidth`
//   for diferente de L. Com emulação de celular, o Chrome alarga a janela de layout até a largura do
//   conteúdo, e aí `scrollWidth <= innerWidth` sozinho não pegaria a rolagem;
// - um diálogo aberto sair da janela (`getBoundingClientRect` fora de [0, L] × [0, A]);
// - o menu inferior (nas páginas autenticadas) não estiver visível abaixo de 1024 px, ou estiver acima;
// - o console tiver erro de JavaScript ou violação de CSP. "Failed to load resource" (por exemplo, o
//   401 de /api/me antes do login) aparece no relatório, mas não reprova.
// Quando há rolagem horizontal, o relatório lista os elementos que passam da borda sem nenhum
// contêiner que os recorte (o caso típico: um `sr-only`, que é `position: absolute`, dentro de um
// `overflow-x-auto` sem `position`).
//
// Também exporta `measureLayout` e `layoutProblems`, para scripts de smoke test.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const DESKTOP_BREAKPOINT = 1024;

/**
 * Medidas de layout da página atual. `screenWidth` (a largura configurada da janela) é a borda usada
 * para listar os elementos que alargam a página; padrão: `innerWidth`.
 */
export async function measureLayout(page, screenWidth) {
  return page.evaluate((screenWidthArg) => {
    const edge = screenWidthArg ?? innerWidth;
    const de = document.documentElement;
    const visible = (el) => {
      if (el === null) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
    };
    // Verdadeiro se nenhum ancestral recorta o elemento: o `overflow` de um ancestral só vale para
    // um descendente `absolute` se o bloco de contenção dele (o ancestral posicionado mais próximo)
    // estiver dentro desse ancestral ou for ele mesmo.
    const escapes = (el) => {
      const own = getComputedStyle(el).position;
      if (own === 'fixed') return false;
      let absolute = own === 'absolute';
      for (let p = el.parentElement; p !== null && p !== de; p = p.parentElement) {
        const cs = getComputedStyle(p);
        const containing = cs.position !== 'static' || cs.transform !== 'none';
        if (absolute && !containing) continue;
        if (cs.overflowX !== 'visible' || cs.position === 'fixed' || p.tagName === 'DIALOG') return false;
        absolute = cs.position === 'absolute';
      }
      return true;
    };
    const describe = (el) => {
      const r = el.getBoundingClientRect();
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 4).join('.') : '';
      const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''} [${Math.round(r.left)}..${Math.round(r.right)}]${text ? ` "${text}"` : ''}`;
    };
    const offenders = [];
    if (de.scrollWidth > edge) {
      for (const el of document.querySelectorAll('body *')) {
        const r = el.getBoundingClientRect();
        if (r.right <= edge + 1 || (r.width === 0 && r.height === 0 && getComputedStyle(el).position !== 'absolute')) continue;
        if (escapes(el)) offenders.push(describe(el));
        if (offenders.length >= 8) break;
      }
    }
    const dialogEl = document.querySelector('dialog[open]');
    const dr = dialogEl?.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="Menu inferior"]');
    const vv = window.visualViewport;
    return {
      innerWidth,
      innerHeight,
      scrollWidth: de.scrollWidth,
      dialog:
        dr === undefined
          ? null
          : {
              left: Math.round(dr.left * 10) / 10,
              right: Math.round(dr.right * 10) / 10,
              top: Math.round(dr.top * 10) / 10,
              bottom: Math.round(dr.bottom * 10) / 10,
              width: Math.round(dr.width * 10) / 10,
            },
      /** `null` nas páginas sem o layout autenticado. */
      bottomNavVisible: nav === null ? null : visible(nav),
      visualViewport: vv ? { scale: vv.scale, offsetLeft: Math.round(vv.offsetLeft) } : null,
      offenders,
    };
  }, screenWidth ?? null);
}

/**
 * Problemas de layout nas medidas de `measureLayout` (lista vazia se estiver tudo certo).
 * `viewport` é a janela configurada no Puppeteer. Com emulação de celular, o Chrome alarga a janela de
 * layout (`innerWidth`) até a largura do conteúdo, então a comparação é com a largura configurada.
 */
export function layoutProblems(m, viewport) {
  const width = viewport.width;
  const height = viewport.height;
  const problems = [];
  if (m.innerWidth !== width) {
    problems.push(`janela de layout com ${m.innerWidth} px em vez de ${width} px (conteúdo mais largo que a tela)`);
  }
  if (m.scrollWidth > width) {
    problems.push(
      `rolagem horizontal: scrollWidth ${m.scrollWidth} > ${width}` +
        (m.offenders.length > 0 ? `; elementos sem recorte: ${m.offenders.join('; ')}` : ''),
    );
  }
  const d = m.dialog;
  if (d !== null && (d.left < -0.5 || d.right > width + 0.5 || d.top < -0.5 || d.bottom > height + 0.5)) {
    problems.push(`diálogo fora da janela: [${d.left}..${d.right}] × [${d.top}..${d.bottom}] em ${width}×${height}`);
  }
  if (m.bottomNavVisible !== null) {
    const expected = width < DESKTOP_BREAKPOINT;
    if (m.bottomNavVisible !== expected) {
      problems.push(`menu inferior ${m.bottomNavVisible ? 'visível' : 'oculto'} a ${width} px`);
    }
  }
  return problems;
}

/** Junta erros de console, de JavaScript e violações de CSP de uma página. */
export async function watchConsole(page) {
  const found = { errors: [], csp: [], network: [] };
  await page.exposeFunction('__checkLayoutCsp', (json) => found.csp.push(JSON.parse(json)));
  await page.evaluateOnNewDocument(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__checkLayoutCsp?.(JSON.stringify({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile }));
    });
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text().slice(0, 300);
    if (text.startsWith('Failed to load resource')) found.network.push(text);
    else found.errors.push(text);
  });
  page.on('pageerror', (err) => found.errors.push(String(err?.message ?? err).slice(0, 300)));
  return found;
}

async function loadPuppeteer() {
  const bases = [join(process.cwd(), 'noop.js'), import.meta.url];
  for (const name of ['puppeteer', 'puppeteer-core']) {
    for (const base of bases) {
      let resolved;
      try {
        resolved = createRequire(base).resolve(name);
      } catch {
        continue;
      }
      const mod = await import(pathToFileURL(resolved).href);
      const api = [mod.default, mod.default?.default, mod].find((m) => typeof m?.launch === 'function');
      if (api !== undefined) return api;
    }
  }
  throw new Error('Puppeteer não encontrado. Rode de uma pasta com `npm i puppeteer` (veja o cabeçalho do script).');
}

function parseViewport(spec) {
  const match = /^(\d+)x(\d+)(:mobile)?$/.exec(spec);
  if (match === null) throw new Error(`--viewport inválido: ${spec} (use 360x740:mobile ou 1366x768)`);
  const mobile = match[3] !== undefined;
  return {
    label: spec,
    width: Number(match[1]),
    height: Number(match[2]),
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
  };
}

async function settle(page) {
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 15_000 }).catch(() => {});
}

async function press(page, handle, touch) {
  if (touch) await handle.tap();
  else await handle.click();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      path: { type: 'string', multiple: true },
      viewport: { type: 'string', multiple: true },
      open: { type: 'string', multiple: true },
      shots: { type: 'string' },
    },
  });
  const base = positionals[0];
  if (base === undefined) throw new Error('Informe a URL do portal. Exemplo: node web/scripts/check-layout.mjs http://localhost:4173');
  const origin = new URL(base).origin;
  const paths = values.path ?? ['/login'];
  const viewports = (values.viewport ?? ['360x740:mobile', '1366x768']).map(parseViewport);
  const openers = values.open ?? [];
  if (values.shots !== undefined) mkdirSync(values.shots, { recursive: true });
  const email = process.env['CHECK_LAYOUT_EMAIL'];
  const password = process.env['CHECK_LAYOUT_PASSWORD'];

  const puppeteer = await loadPuppeteer();
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env['CHROME_PATH'] || undefined });
  let failures = 0;
  const report = (label, problems) => {
    if (problems.length === 0) {
      console.log(`OK    ${label}`);
    } else {
      failures += 1;
      console.log(`FALHA ${label}`);
      for (const p of problems) console.log(`      ${p}`);
    }
  };
  try {
    for (const viewport of viewports) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      await page.setViewport(viewport);
      const found = await watchConsole(page);
      if (email && password) {
        await page.goto(`${origin}/login`, { waitUntil: 'networkidle0' });
        await page.locator('input[name="email"]').fill(email);
        await page.locator('input[name="password"]').fill(password);
        const submit = await page.waitForSelector('form button[type="submit"]');
        await press(page, submit, viewport.isMobile);
        await page.waitForFunction(() => location.pathname !== '/login');
        await settle(page);
      }
      for (const path of paths) {
        await page.goto(`${origin}${path}`, { waitUntil: 'networkidle0' });
        await settle(page);
        const slug = `${viewport.width}x${viewport.height}${path.replace(/[^a-z0-9]+/gi, '-')}`.replace(/-$/, '');
        const m = await measureLayout(page, viewport.width);
        if (values.shots !== undefined) await page.screenshot({ path: join(values.shots, `${slug}.png`) });
        report(`${viewport.label} ${path}: scrollWidth ${m.scrollWidth}, innerWidth ${m.innerWidth}`, layoutProblems(m, viewport));
        for (const text of openers) {
          const handle = await page.evaluateHandle(
            (t) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === t && b.getClientRects().length > 0) ?? null,
            text,
          );
          const button = handle.asElement();
          if (button === null) continue;
          await press(page, button, viewport.isMobile);
          await page.waitForSelector('dialog[open]');
          await settle(page);
          const dm = await measureLayout(page, viewport.width);
          if (values.shots !== undefined) {
            await page.screenshot({ path: join(values.shots, `${slug}-${text.replace(/[^a-z0-9]+/gi, '-')}.png`) });
          }
          const rect = dm.dialog === null ? 'sem diálogo' : `diálogo [${dm.dialog.left}..${dm.dialog.right}]`;
          report(`${viewport.label} ${path} › "${text}": scrollWidth ${dm.scrollWidth}, innerWidth ${dm.innerWidth}, ${rect}`, layoutProblems(dm, viewport));
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => document.querySelector('dialog[open]') === null);
        }
      }
      const consoleProblems = [
        ...found.errors.map((e) => `erro no console: ${e}`),
        ...found.csp.map((c) => `violação de CSP: ${c.directive} bloqueou ${c.blocked} em ${c.source}`),
      ];
      report(`${viewport.label} console (${found.network.length} "Failed to load resource" ignorados)`, consoleProblems);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log(failures === 0 ? '\nLayout sem problemas.' : `\n${failures} conferência(s) com problema.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(String(error?.message ?? error));
    process.exitCode = 1;
  });
}
