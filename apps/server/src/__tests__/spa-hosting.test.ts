import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { DEMO_SEED_ACCOUNTS } from '../db/seed.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeWebDist(): string {
  const distDir = createTempDir('caiwutong-webdist-');
  const assetsDir = path.join(distDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(
    path.join(distDir, 'index.html'),
    '<!doctype html><html><head><title>财务通</title></head><body><div id="app"></div></body></html>',
    'utf8',
  );
  fs.writeFileSync(path.join(assetsDir, 'app-abc123.js'), 'console.log("caiwutong");', 'utf8');
  fs.writeFileSync(path.join(assetsDir, 'style-def456.css'), 'body{margin:0;}', 'utf8');
  fs.writeFileSync(path.join(distDir, 'favicon.ico'), 'ico-bytes', 'utf8');
  // Even if someone places a WW_verify file in dist, /data/verify route must take precedence
  fs.writeFileSync(path.join(distDir, 'WW_verify_test99.txt'), 'wrong-static-content', 'utf8');
  return distDir;
}

afterEach(() => {
  delete process.env.COOKIE_SECURE;
  delete process.env.CORS_ORIGINS;
  delete process.env.NODE_ENV;
  delete process.env.WEB_DIST_DIR;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SPA Static Hosting, Health demoMode & COOKIE_SECURE Override', () => {
  it('returns { ok: true, demoMode } from GET /api/health reflecting demoSeed', async () => {
    const dataDirDemo = createTempDir('caiwutong-health-demo-');
    const appDemo = await buildApp({ dataDir: dataDirDemo, demoSeed: true, webDistDir: false });
    try {
      const res = await appDemo.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, demoMode: true });
    } finally {
      await appDemo.close();
    }

    const dataDirProd = createTempDir('caiwutong-health-prod-');
    const appProd = await buildApp({ dataDir: dataDirProd, demoSeed: false, webDistDir: false });
    try {
      const res = await appProd.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, demoMode: false });
    } finally {
      await appProd.close();
    }
  });

  it('supports COOKIE_SECURE=false override in production over HTTP and defaults to Secure in production', async () => {
    const dataDir = createTempDir('caiwutong-cookie-');
    process.env.NODE_ENV = 'production';
    delete process.env.COOKIE_SECURE;

    const appDefaultProd = await buildApp({ dataDir, demoSeed: true, webDistDir: false });
    try {
      const res = await appDefaultProd.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'hr',
          password: DEMO_SEED_ACCOUNTS[0]!.password,
          clientType: 'web',
        },
      });
      expect(res.statusCode).toBe(200);
      const setCookies = res.headers['set-cookie'];
      const cookieList = Array.isArray(setCookies) ? setCookies : [String(setCookies ?? '')];
      expect(cookieList.some((c) => c.includes('cwt_access=') && c.includes('Secure'))).toBe(true);
    } finally {
      await appDefaultProd.close();
    }

    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SECURE = 'false';

    const appLanDemo = await buildApp({ dataDir, demoSeed: true, webDistDir: false });
    try {
      const res = await appLanDemo.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'hr',
          password: DEMO_SEED_ACCOUNTS[0]!.password,
          clientType: 'web',
        },
      });
      expect(res.statusCode).toBe(200);
      const setCookies = res.headers['set-cookie'];
      const cookieList = Array.isArray(setCookies) ? setCookies : [String(setCookies ?? '')];
      expect(cookieList.some((c) => c.includes('cwt_access='))).toBe(true);
      expect(cookieList.every((c) => !c.includes('; Secure'))).toBe(true);
    } finally {
      await appLanDemo.close();
    }
  });

  it('serves SPA assets, falls back non-API GET/HEAD routes to index.html, keeps /api/* 404 JSON, and prioritizes WW_verify_*.txt', async () => {
    const dataDir = createTempDir('caiwutong-spa-data-');
    const webDistDir = createFakeWebDist();

    const app = await buildApp({ dataDir, demoSeed: true, webDistDir });
    try {
      // 1. GET /
      const rootRes = await app.inject({ method: 'GET', url: '/' });
      expect(rootRes.statusCode).toBe(200);
      expect(rootRes.headers['content-type']).toContain('text/html');
      expect(rootRes.headers['cache-control']).toBe('no-cache');
      expect(rootRes.body).toContain('<div id="app"></div>');

      // 2. HEAD /
      const headRootRes = await app.inject({ method: 'HEAD', url: '/' });
      expect(headRootRes.statusCode).toBe(200);
      expect(headRootRes.headers['content-type']).toContain('text/html');
      expect(headRootRes.body).toBe('');

      // 3. Static JS & CSS assets with proper MIME types and immutable Cache-Control
      const jsRes = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
      expect(jsRes.statusCode).toBe(200);
      expect(jsRes.headers['content-type']).toContain('application/javascript');
      expect(jsRes.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(jsRes.body).toContain('console.log("caiwutong")');

      const cssRes = await app.inject({ method: 'GET', url: '/assets/style-def456.css' });
      expect(cssRes.statusCode).toBe(200);
      expect(cssRes.headers['content-type']).toContain('text/css');

      const icoRes = await app.inject({ method: 'GET', url: '/favicon.ico' });
      expect(icoRes.statusCode).toBe(200);
      expect(icoRes.headers['cache-control']).toBe('public, max-age=3600');

      // 4. Missing asset must return 404, not index.html
      const missingAssetRes = await app.inject({ method: 'GET', url: '/assets/missing-999.js' });
      expect(missingAssetRes.statusCode).toBe(404);

      // 5. SPA route fallback (with query params)
      const spaRouteRes = await app.inject({ method: 'GET', url: '/vouchers/123?from=push' });
      expect(spaRouteRes.statusCode).toBe(200);
      expect(spaRouteRes.headers['content-type']).toContain('text/html');
      expect(spaRouteRes.headers['cache-control']).toBe('no-cache');
      expect(spaRouteRes.body).toContain('<div id="app"></div>');

      // 6. Unknown /api/* must return JSON 404, never index.html
      const api404Get = await app.inject({ method: 'GET', url: '/api/nonexistent' });
      expect(api404Get.statusCode).toBe(404);
      expect(api404Get.headers['content-type']).toContain('application/json');
      expect(api404Get.json()).toMatchObject({ error: 'NOT_FOUND' });

      const api404Post = await app.inject({ method: 'POST', url: '/api/nonexistent' });
      expect(api404Post.statusCode).toBe(404);
      expect(api404Post.headers['content-type']).toContain('application/json');

      // Non-GET/HEAD on non-API path must also return 404 JSON
      const nonGetSpa = await app.inject({ method: 'POST', url: '/vouchers/123' });
      expect(nonGetSpa.statusCode).toBe(404);

      // 7. WW_verify_*.txt precedence over SPA fallback and static files
      const missingVerifyRes = await app.inject({ method: 'GET', url: '/WW_verify_absent.txt' });
      expect(missingVerifyRes.statusCode).toBe(404);
      expect(missingVerifyRes.headers['content-type']).toContain('application/json');

      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          username: 'admin',
          password: DEMO_SEED_ACCOUNTS.find((a) => a.username === 'admin')!.password,
          clientType: 'android',
        },
      });
      const adminToken = adminLogin.json<{ accessToken: string }>().accessToken;

      const uploadVerify = await app.inject({
        method: 'POST',
        url: '/api/settings/verify-file',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { filename: 'WW_verify_test99.txt', content: 'official-wecom-token-99' },
      });
      expect(uploadVerify.statusCode).toBe(200);

      const getVerify = await app.inject({ method: 'GET', url: '/WW_verify_test99.txt' });
      expect(getVerify.statusCode).toBe(200);
      expect(getVerify.headers['content-type']).toContain('text/plain');
      expect(getVerify.body).toBe('official-wecom-token-99');
    } finally {
      await app.close();
    }
  });

  it('reads WEB_DIST_DIR from environment when webDistDir option is omitted', async () => {
    const dataDir = createTempDir('caiwutong-webenv-data-');
    const webDistDir = createFakeWebDist();
    process.env.WEB_DIST_DIR = webDistDir;

    const app = await buildApp({ dataDir, demoSeed: false });
    try {
      const res = await app.inject({ method: 'GET', url: '/boss/pending' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.body).toContain('<div id="app"></div>');
    } finally {
      await app.close();
    }
  });

  it('allows Capacitor Android origins with CORS preflight and response headers while blocking disallowed origins', async () => {
    const dataDir = createTempDir('caiwutong-cors-data-');
    const webDistDir = createFakeWebDist();
    process.env.CORS_ORIGINS = 'https://custom-app.example.com, *';

    const app = await buildApp({ dataDir, demoSeed: true, webDistDir });
    try {
      // 1. OPTIONS preflight for http://localhost returns 204 directly without hitting auth or SPA
      const preflightRes = await app.inject({
        method: 'OPTIONS',
        url: '/api/auth/login',
        headers: {
          origin: 'http://localhost',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,authorization',
        },
      });
      expect(preflightRes.statusCode).toBe(204);
      expect(preflightRes.body).toBe('');
      expect(preflightRes.headers['vary']).toBe('Origin');
      expect(preflightRes.headers['access-control-allow-origin']).toBe('http://localhost');
      expect(preflightRes.headers['access-control-allow-methods']).toBe(
        'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      );
      expect(preflightRes.headers['access-control-allow-headers']).toContain('Authorization');
      expect(preflightRes.headers['access-control-allow-headers']).toContain('Content-Type');
      expect(preflightRes.headers['access-control-expose-headers']).toBe('Content-Disposition');
      expect(preflightRes.headers['access-control-max-age']).toBe('86400');

      // 2. GET /api/health with https://localhost returns 200 with CORS header
      const httpsLocalRes = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { origin: 'https://localhost' },
      });
      expect(httpsLocalRes.statusCode).toBe(200);
      expect(httpsLocalRes.headers['vary']).toBe('Origin');
      expect(httpsLocalRes.headers['access-control-allow-origin']).toBe('https://localhost');

      // 3. capacitor://localhost and custom CORS_ORIGINS are also allowed
      const capRes = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { origin: 'capacitor://localhost' },
      });
      expect(capRes.statusCode).toBe(200);
      expect(capRes.headers['access-control-allow-origin']).toBe('capacitor://localhost');

      const customRes = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { origin: 'https://custom-app.example.com' },
      });
      expect(customRes.statusCode).toBe(200);
      expect(customRes.headers['access-control-allow-origin']).toBe(
        'https://custom-app.example.com',
      );

      // 4. Disallowed origin must NOT receive Access-Control-Allow-Origin (even if '*' was in CORS_ORIGINS)
      const evilRes = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { origin: 'https://evil.example.com' },
      });
      expect(evilRes.statusCode).toBe(200);
      expect(evilRes.headers['vary']).toBe('Origin');
      expect(evilRes.headers['access-control-allow-origin']).toBeUndefined();

      const evilPreflight = await app.inject({
        method: 'OPTIONS',
        url: '/api/vouchers',
        headers: { origin: 'https://evil.example.com' },
      });
      expect(evilPreflight.statusCode).toBe(204);
      expect(evilPreflight.headers['vary']).toBe('Origin');
      expect(evilPreflight.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
