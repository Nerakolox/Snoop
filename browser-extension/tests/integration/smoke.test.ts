import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { domainMatchesIgnored, normalizeDomainFromUrl, normalizeSiteFromUrl } from "../../src/core/domain";

const root = new URL("../../", import.meta.url);
const source = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

const dist = new URL("dist/", root);

function builtAsset(path: string): URL {
  const file = new URL(path.replace(/^\//, ""), dist);
  assert.ok(file.href.startsWith(dist.href), `Expected a local dist asset: ${path}`);
  const stat = statSync(file);
  assert.ok(stat.isFile() && stat.size > 0, `Invalid dist asset: ${path}`);
  return file;
}

test("MV3 entry points and minimum permissions", () => {
  assert.equal(source.manifest_version, 3);
  assert.equal(source.version, version);
  assert.equal(source.background.type, "module");
  assert.equal(source.action.default_popup, "popup.html");
  assert.equal(source.options_page, "dashboard.html#settings");
  assert.deepEqual([...source.permissions].sort(), ["alarms", "favicon", "idle", "tabs"]);
  assert.equal(source.host_permissions, undefined);
  assert.deepEqual(source.optional_host_permissions ?? [], []);
  assert.deepEqual(source.optional_permissions, ["nativeMessaging"]);
  assert.equal(source.key, undefined);
  assert.equal(source.incognito, "not_allowed");
});

test("dist ships the same manifest, service worker, popup and settings page", () => {
  const manifest = JSON.parse(readFileSync(builtAsset("manifest.json"), "utf8"));
  assert.deepEqual(manifest, { ...source, version });
  builtAsset(manifest.background.service_worker);
  for (const icon of Object.values<string>(manifest.icons)) builtAsset(icon);
  for (const page of [manifest.action.default_popup, manifest.options_page.split("#")[0]]) {
    const html = readFileSync(builtAsset(page), "utf8");
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)];
    assert.ok(scripts.length, `${page} has no script entry`);
    for (const [, src] of scripts) builtAsset(src);
    for (const [, href] of html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["']/gi)) builtAsset(href);
  }
});

test("domain extraction respects public and private suffixes and discards URL details", () => {
  assert.deepEqual(normalizeSiteFromUrl("https://Docs.Example.co.uk/path?q=test#x"), {
    host: "docs.example.co.uk", domain: "example.co.uk",
  });
  assert.equal(normalizeDomainFromUrl("https://alice.github.io/project"), "alice.github.io");
  for (const url of ["chrome://newtab/", "file:///test", "http://localhost/", "http://127.0.0.1/"]) {
    assert.equal(normalizeDomainFromUrl(url), null, url);
  }
});

test("ignore rules distinguish exact hosts from wildcard subdomains", () => {
  const exact = ["docs.example.com"];
  assert.equal(domainMatchesIgnored("docs.example.com", exact), true);
  assert.equal(domainMatchesIgnored("www.example.com", exact), false);
  assert.equal(domainMatchesIgnored("api.docs.example.com", exact), false);
  assert.equal(domainMatchesIgnored("example.com", ["*.example.com"]), true);
  assert.equal(domainMatchesIgnored("www.example.com", ["*.example.com"]), true);
  assert.equal(domainMatchesIgnored("notexample.com", ["*.example.com"]), false);
});
