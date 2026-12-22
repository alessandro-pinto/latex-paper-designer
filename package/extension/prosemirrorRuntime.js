'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');

const RUNTIME_VERSION = 'pm-web-runtime-v2';
const LEGACY_RUNTIME_VERSION = 'pm-node-runtime-v1';
const PACKAGES = {
  'orderedmap': '2.1.1',
  'w3c-keyname': '2.2.8',
  'rope-sequence': '1.3.4',
  'prosemirror-model': '1.25.11',
  'prosemirror-transform': '1.12.0',
  'prosemirror-state': '1.4.4',
  'prosemirror-view': '1.42.3',
  'prosemirror-commands': '1.7.2',
  'prosemirror-keymap': '1.2.3',
  'prosemirror-history': '1.5.0',
  'prosemirror-schema-list': '1.5.1'
};

function runtimeDir(globalStoragePath) {
  return path.join(globalStoragePath, 'prosemirror-runtime', RUNTIME_VERSION);
}
function legacyRuntimeDir(globalStoragePath) {
  return path.join(globalStoragePath, 'prosemirror-runtime', LEGACY_RUNTIME_VERSION);
}

function packageDir(root, name) {
  return path.join(root, 'node_modules', ...name.split('/'));
}

function moduleEntry(pkg) {
  const ex = pkg && pkg.exports;
  const pick = value => {
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object') return pick(value.import) || pick(value.browser) || pick(value.default) || pick(value['.']);
    return null;
  };
  return String(pkg.module || pick(ex && (ex['.'] || ex)) || pkg.main || 'dist/index.js').replace(/^\.\//, '');
}


function barePackageName(specifier) {
  const s = String(specifier || '');
  if (!s || s.startsWith('.') || s.startsWith('/') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(s)) return null;
  const parts = s.split('/');
  return s.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function relativeModuleSpecifier(fromFile, toFile) {
  let rel = path.relative(path.dirname(fromFile), toFile).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

function resolveBareTarget(runtimeRoot, manifest, specifier) {
  const pkgName = barePackageName(specifier);
  if (!pkgName || !manifest.entries?.[pkgName]) return null;
  const suffix = specifier.slice(pkgName.length).replace(/^\//, '');
  if (!suffix) return path.join(runtimeRoot, 'web_modules', ...pkgName.split('/'), manifest.entries[pkgName]);
  // ProseMirror currently imports package roots only, but handle ordinary
  // package subpaths conservatively for future versions.
  const pkgRoot = path.join(runtimeRoot, 'web_modules', ...pkgName.split('/'));
  const candidates = [suffix, suffix + '.js', path.join(suffix, 'index.js')];
  for (const c of candidates) {
    const target = path.join(pkgRoot, c);
    if (fs.existsSync(target)) return target;
  }
  return path.join(pkgRoot, suffix);
}

function rewriteEsmSpecifiers(source, sourceOutPath, runtimeRoot, manifest) {
  const rewrite = spec => {
    const target = resolveBareTarget(runtimeRoot, manifest, spec);
    return target ? relativeModuleSpecifier(sourceOutPath, target) : spec;
  };
  let out = String(source);
  // import ... from 'pkg' / export ... from 'pkg'
  out = out.replace(/\b(from\s*)(['"])([^'"]+)\2/g, (m, pre, q, spec) => `${pre}${q}${rewrite(spec)}${q}`);
  // side-effect imports: import 'pkg'
  out = out.replace(/\b(import\s*)(['"])([^'"]+)\2/g, (m, pre, q, spec) => `${pre}${q}${rewrite(spec)}${q}`);
  // dynamic imports with string literals
  out = out.replace(/\b(import\s*\(\s*)(['"])([^'"]+)\2(\s*\))/g, (m, pre, q, spec, post) => `${pre}${q}${rewrite(spec)}${q}${post}`);
  return out;
}

async function buildWebModules(runtimeRoot, manifest) {
  const webRoot = path.join(runtimeRoot, 'web_modules');
  await fsp.rm(webRoot, { recursive: true, force: true });
  // First copy every package so relative imports and package assets keep the
  // same layout. Then rewrite ESM JavaScript in the copy only; the official
  // npm payload under node_modules remains untouched.
  for (const name of Object.keys(PACKAGES)) {
    const srcRoot = packageDir(runtimeRoot, name);
    const dstRoot = path.join(webRoot, ...name.split('/'));
    await fsp.cp(srcRoot, dstRoot, { recursive: true });
  }
  for (const name of Object.keys(PACKAGES)) {
    const dstRoot = path.join(webRoot, ...name.split('/'));
    const stack = [dstRoot];
    while (stack.length) {
      const dir = stack.pop();
      for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, ent.name);
        if (ent.isDirectory()) { stack.push(file); continue; }
        if (!ent.isFile() || !/\.(?:m?js)$/i.test(ent.name)) continue;
        const text = await fsp.readFile(file, 'utf8');
        const rewritten = rewriteEsmSpecifiers(text, file, runtimeRoot, manifest);
        if (rewritten !== text) await fsp.writeFile(file, rewritten, 'utf8');
      }
    }
  }
  manifest.webEntries = {};
  for (const [name, entry] of Object.entries(manifest.entries || {})) {
    const p = path.join(webRoot, ...name.split('/'), entry);
    if (!fs.existsSync(p)) throw new Error(`Web module entry missing for ${name}: ${entry}`);
    manifest.webEntries[name] = path.relative(runtimeRoot, p).replace(/\\/g, '/');
  }
}

async function inspectRuntime(dir) {
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  let manifest;
  try { manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')); }
  catch (_) { return null; }
  if (manifest.runtimeVersion !== RUNTIME_VERSION) return null;
  for (const [name, version] of Object.entries(PACKAGES)) {
    if (manifest.packages?.[name] !== version) return null;
    const pdir = packageDir(dir, name);
    const pkgPath = path.join(pdir, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    let pkg;
    try { pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8')); }
    catch (_) { return null; }
    if (pkg.version !== version) return null;
    const entry = manifest.entries?.[name] || moduleEntry(pkg);
    if (!entry || !fs.existsSync(path.join(pdir, entry))) return null;
    const webEntry = manifest.webEntries?.[name];
    if (!webEntry || !fs.existsSync(path.join(dir, webEntry))) return null;
  }
  return { dir, manifestPath, manifest };
}

async function findInstalledRuntime(globalStoragePath) {
  return inspectRuntime(runtimeDir(globalStoragePath));
}


async function migrateLegacyRuntime(globalStoragePath, output) {
  const legacy = legacyRuntimeDir(globalStoragePath);
  const manifestPath = path.join(legacy, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  let old;
  try { old = JSON.parse(await fsp.readFile(manifestPath, 'utf8')); }
  catch (_) { return null; }
  if (old.runtimeVersion !== LEGACY_RUNTIME_VERSION) return null;
  for (const [name, version] of Object.entries(PACKAGES)) {
    const pkgPath = path.join(packageDir(legacy, name), 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    let pkg;
    try { pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8')); } catch (_) { return null; }
    if (pkg.version !== version) return null;
  }

  const finalDir = runtimeDir(globalStoragePath);
  const tmpDir = `${finalDir}.migrate-${process.pid}-${Date.now()}`;
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(tmpDir, { recursive: true });
  try {
    output?.appendLine('[ProseMirror] migrating the already-installed runtime to the webview-safe module format');
    await fsp.cp(path.join(legacy, 'node_modules'), path.join(tmpDir, 'node_modules'), { recursive: true });
    const entries = {};
    const integrity = {};
    for (const [name] of Object.entries(PACKAGES)) {
      const pdir = packageDir(tmpDir, name);
      const pkg = JSON.parse(await fsp.readFile(path.join(pdir, 'package.json'), 'utf8'));
      const entry = moduleEntry(pkg);
      entries[name] = entry.replace(/\\/g, '/');
      integrity[name] = crypto.createHash('sha256').update(await fsp.readFile(path.join(pdir, entry))).digest('hex');
    }
    const manifest = { runtimeVersion:RUNTIME_VERSION, packages:PACKAGES, entries, integrity,
      installedAt:new Date().toISOString(), source:'migrated local pm-node-runtime-v1' };
    await buildWebModules(tmpDir, manifest);
    await fsp.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    await fsp.rm(finalDir, { recursive:true, force:true });
    await fsp.rename(tmpDir, finalDir);
    const installed = await inspectRuntime(finalDir);
    if (!installed) throw new Error('Migrated ProseMirror runtime failed verification.');
    output?.appendLine(`[ProseMirror] migrated local runtime ready at ${finalDir}`);
    return installed;
  } catch (err) {
    await fsp.rm(tmpDir, { recursive:true, force:true }).catch(()=>{});
    output?.appendLine(`[ProseMirror] local runtime migration failed: ${err?.message || err}`);
    return null;
  }
}

async function ensureRuntime(globalStoragePath, output, force = false) {
  const finalDir = runtimeDir(globalStoragePath);
  if (!force) {
    const installed = await inspectRuntime(finalDir);
    if (installed) return installed;
    const migrated = await migrateLegacyRuntime(globalStoragePath, output);
    if (migrated) return migrated;
  }

  await fsp.mkdir(path.dirname(finalDir), { recursive: true });
  const tmpDir = `${finalDir}.install-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await fsp.rm(tmpDir, { recursive: true, force: true });
  await fsp.mkdir(path.join(tmpDir, 'node_modules'), { recursive: true });

  try {
    // Keep concurrency modest. This is a one-time local runtime installation,
    // and using the registry tarballs intact avoids any module-source rewriting.
    const queue = Object.entries(PACKAGES);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (true) {
        const i = cursor++;
        if (i >= queue.length) return;
        const [name, version] = queue[i];
        output?.appendLine(`[ProseMirror] downloading ${name}@${version}`);
        const tgz = await downloadPackage(name, version);
        const dest = packageDir(tmpDir, name);
        await fsp.mkdir(dest, { recursive: true });
        extractNpmTarball(tgz, dest);
      }
    });
    await Promise.all(workers);

    const entries = {};
    const integrity = {};
    for (const [name, version] of Object.entries(PACKAGES)) {
      const pdir = packageDir(tmpDir, name);
      const pkg = JSON.parse(await fsp.readFile(path.join(pdir, 'package.json'), 'utf8'));
      if (pkg.version !== version) throw new Error(`Installed ${name} version ${pkg.version}, expected ${version}.`);
      const entry = moduleEntry(pkg);
      const entryPath = path.join(pdir, entry);
      if (!fs.existsSync(entryPath)) throw new Error(`Module entry missing for ${name}: ${entry}`);
      entries[name] = entry.replace(/\\/g, '/');
      integrity[name] = crypto.createHash('sha256').update(await fsp.readFile(entryPath)).digest('hex');
    }

    const manifest = {
      runtimeVersion: RUNTIME_VERSION,
      packages: PACKAGES,
      entries,
      integrity,
      installedAt: new Date().toISOString(),
      source: 'registry.npmjs.org package tarballs'
    };
    await buildWebModules(tmpDir, manifest);
    await fsp.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    // Replace only after the new runtime has been fully verified.
    await fsp.rm(finalDir, { recursive: true, force: true });
    await fsp.rename(tmpDir, finalDir);
    const installed = await inspectRuntime(finalDir);
    if (!installed) throw new Error('ProseMirror runtime verification failed after installation.');
    output?.appendLine(`[ProseMirror] local runtime ready at ${finalDir}`);
    return installed;
  } catch (err) {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

async function invalidateRuntime(globalStoragePath) {
  await fsp.rm(runtimeDir(globalStoragePath), { recursive: true, force: true });
}

function packageTarballUrl(name, version) {
  const base = name.includes('/') ? name.split('/').pop() : name;
  const encodedName = name.startsWith('@') ? name.replace('/', '%2f') : name;
  return `https://registry.npmjs.org/${encodedName}/-/${base}-${version}.tgz`;
}

function downloadPackage(name, version) {
  return fetchBuffer(packageTarballUrl(name, version), 5, 30000);
}

function fetchBuffer(url, redirects = 5, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'LaTeX-Paper-Designer/0.9.3',
        'Accept': 'application/octet-stream,application/gzip,*/*'
      }
    }, res => {
      const code = Number(res.statusCode || 0);
      if (code >= 300 && code < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(fetchBuffer(new URL(res.headers.location, url).toString(), redirects - 1, timeoutMs));
      }
      if (code !== 200) {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => reject(new Error(`HTTP ${code} fetching ${url}: ${Buffer.concat(chunks).toString('utf8').slice(0, 250)}`)));
        return;
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timeout fetching ${url}`)));
    req.on('error', reject);
  });
}

function extractNpmTarball(tgz, destination) {
  const tar = zlib.gunzipSync(tgz);
  let offset = 0;
  let paxPath = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every(b => b === 0)) break;
    const rawName = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const type = String.fromCharCode(header[156] || 0);
    const size = parseTarNumber(header, 124, 12);
    const data = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (type === 'x' || type === 'g') {
      const attrs = parsePax(data.toString('utf8'));
      if (attrs.path) paxPath = attrs.path;
      continue;
    }

    let name = paxPath || (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;
    name = name.replace(/^\.\//, '').replace(/^package\//, '');
    if (!name) continue;
    const normalized = path.posix.normalize(name);
    if (normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
      throw new Error(`Unsafe path in npm tarball: ${name}`);
    }
    const out = path.join(destination, ...normalized.split('/'));
    if (type === '5') {
      fs.mkdirSync(out, { recursive: true });
    } else if (type === '0' || type === '\0' || type === '') {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, data);
    }
  }
}

function readTarString(buf, start, length) {
  return buf.subarray(start, start + length).toString('utf8').replace(/\0.*$/, '').trim();
}
function parseTarNumber(buf, start, length) {
  const s = readTarString(buf, start, length).trim();
  return s ? parseInt(s, 8) || 0 : 0;
}
function parsePax(text) {
  const out = {};
  let i = 0;
  while (i < text.length) {
    const space = text.indexOf(' ', i);
    if (space < 0) break;
    const len = parseInt(text.slice(i, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, i + len).replace(/\n$/, '');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

module.exports = {
  PACKAGES,
  RUNTIME_VERSION,
  runtimeDir,
  findInstalledRuntime,
  ensureRuntime,
  invalidateRuntime,
  extractNpmTarball,
  moduleEntry,
  packageTarballUrl,
  barePackageName,
  rewriteEsmSpecifiers,
  buildWebModules,
  migrateLegacyRuntime,
  LEGACY_RUNTIME_VERSION
};
