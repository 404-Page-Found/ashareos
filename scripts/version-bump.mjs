#!/usr/bin/env node
// Bump the versioned files to the tag's version and commit the result through
// the GitHub API, so the Release workflow can tag the bumped commit instead of
// requiring a separate version PR. Prints the release commit SHA on stdout
// (the base SHA unchanged when package.json already names the tag's version).
// Usage: node scripts/version-bump.mjs <tag> <base-sha>
// Env: GH_TOKEN or GITHUB_TOKEN, GITHUB_REPOSITORY (owner/repo).

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const AUTHOR = { name: '404-Page-Found', email: '139850808+404-Page-Found@users.noreply.github.com' };

// The files the bump touches, relative to the repository root.
export const VERSIONED_FILES = ['package.json', 'package-lock.json', 'CHANGELOG.md'];

export function bumpJsonVersion(content, version) {
  const data = JSON.parse(content);
  data.version = version;
  if (data.packages?.['']) data.packages[''].version = version;
  return JSON.stringify(data, null, 2) + '\n';
}

export function bumpChangelog(content, version, date) {
  const marker = '## [未发布]';
  const index = content.indexOf(marker);
  if (index === -1) throw new Error('CHANGELOG.md has no "## [未发布]" section; update the bump list');
  const at = index + marker.length;
  return `${content.slice(0, at)}\n\n## [${version}] - ${date}${content.slice(at)}`;
}

// Edit the versioned files in place. Returns the changed files and the
// previous version; a matching package.json version is a no-op.
export function bumpFiles(root, version, date, read = (file) => readFileSync(`${root}/${file}`, 'utf8'), write = (file, content) => writeFileSync(`${root}/${file}`, content)) {
  const old = JSON.parse(read('package.json')).version;
  if (old === version) return { changed: [], old };
  const changed = [];
  for (const file of ['package.json', 'package-lock.json']) {
    write(file, bumpJsonVersion(read(file), version));
    changed.push(file);
  }
  write('CHANGELOG.md', bumpChangelog(read('CHANGELOG.md'), version, date));
  changed.push('CHANGELOG.md');
  return { changed, old };
}

async function api(repo, token, method, route, body) {
  const res = await fetch(`https://api.github.com/repos/${repo}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'ashareos-release-workflow',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub API ${method} ${route} failed: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function commitBump(root, repo, token, base, message, files) {
  const tree = await Promise.all(files.map(async (file) => {
    const blob = await api(repo, token, 'POST', '/git/blobs', {
      content: readFileSync(`${root}/${file}`).toString('base64'),
      encoding: 'base64',
    });
    return { path: file, mode: '100644', type: 'blob', sha: blob.sha };
  }));
  const baseCommit = await api(repo, token, 'GET', `/git/commits/${base}`);
  const newTree = await api(repo, token, 'POST', '/git/trees', { base_tree: baseCommit.tree.sha, tree });
  const commit = await api(repo, token, 'POST', '/git/commits', { message, tree: newTree.sha, parents: [base], author: AUTHOR });
  return commit.sha;
}

// The changelog dates each release in the maintainer's timezone.
function sydneyDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
}

const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

async function main() {
  const [tag, base] = process.argv.slice(2);
  if (!tag || !base) throw new Error('usage: node scripts/version-bump.mjs <tag> <base-sha>');
  const version = tag.replace(/^v/, '');
  if (!VERSION_PATTERN.test(version)) {
    throw new Error(`tag must be v<version> (e.g. v2026.12.4 or v2026.12.4-beta.1), got ${tag}`);
  }
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!repo || !token) throw new Error('GITHUB_REPOSITORY and GH_TOKEN are required');
  const root = decodeURIComponent(new URL('..', import.meta.url).pathname);
  const { changed, old } = bumpFiles(root, version, sydneyDate());
  if (changed.length === 0) {
    console.log(base);
    return;
  }
  // Only log values whose shape is verified; the API response is untrusted data.
  if (!VERSION_PATTERN.test(old)) throw new Error('package.json version is not a version');
  const sha = await commitBump(root, repo, token, base, `Prepare v${version}`, changed);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('the API returned no commit SHA');
  console.error(`Bumped ${old} -> ${version} in ${changed.length} files; commit ${sha}`);
  console.log(sha);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message.replace(/[\r\n]+/g, ' '));
    process.exit(1);
  }
}
