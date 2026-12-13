// Your private overlay: small changes of your own that every run lays over the files this setup
// writes, so your machine is the public template plus your overlay and the two cannot drift.
// docs/full-workflow.md "Your private overlay" describes the format. Pure apart from reading the
// overlay folder, so tests feed it text.

import fs from 'node:fs';
import path from 'node:path';

// Where the overlay is looked for unless SETUP_OVERLAY says otherwise. Used only when it exists.
export const OVERLAY_DEFAULT = '~/.dotfiles/setup-overlay';
// One overlay file per target: the target's path below your home folder, plus this suffix.
export const OVERLAY_SUFFIX = '.overlay.json';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * JSON Merge Patch (RFC 7396): an object in `patch` merges key by key, null removes a key, and
 * anything else (an array, a string, a number) replaces the value whole.
 */
export function mergePatch(target, patch) {
  if (!isObject(patch)) return patch;
  const out = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

/**
 * Lay one overlay over `text`, the file as the public template renders it. `merge` (JSON files
 * only) is a merge patch; `edits` is a list of { find, replace }, applied in order, where each
 * `find` must occur exactly once. A `find` that no longer matches means the public template
 * changed under your overlay: that throws, so the step fails and says which edit to update,
 * instead of writing a file that silently lost your change.
 */
export function applyOverlay(text, overlay, label = 'overlay') {
  let out = String(text);
  if (overlay.merge !== undefined) {
    let data;
    try {
      data = JSON.parse(out);
    } catch {
      throw new Error(`${label}: "merge" works only on a JSON file`);
    }
    out = `${JSON.stringify(mergePatch(data, overlay.merge), null, 2)}\n`;
  }
  for (const [i, edit] of (overlay.edits ?? []).entries()) {
    if (typeof edit?.find !== 'string' || typeof edit?.replace !== 'string' || !edit.find) {
      throw new Error(`${label}: edit ${i + 1} needs a non-empty "find" and a "replace" text`);
    }
    const count = out.split(edit.find).length - 1;
    if (count !== 1) {
      const where = count ? `matches ${count} places` : 'no longer matches';
      throw new Error(`${label}: edit ${i + 1} ${where} in the text this setup writes now (the public template changed); update that edit, then run again`);
    }
    out = out.replace(edit.find, () => edit.replace);
  }
  return out;
}

/** The overlay file for `target` in `dir`, or null when the target is outside `home` or has none. */
export function overlayFile(dir, home, target) {
  const rel = path.relative(path.resolve(home), path.resolve(target));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const file = path.join(dir, `${rel}${OVERLAY_SUFFIX}`);
  return fs.existsSync(file) ? file : null;
}

/** Read and check one overlay file: an object with only `merge` and `edits`. */
export function readOverlay(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: not valid JSON (${e.message})`);
  }
  if (!isObject(data)) throw new Error(`${file}: must be an object with "merge" and/or "edits"`);
  const extra = Object.keys(data).filter((k) => k !== 'merge' && k !== 'edits' && !k.startsWith('//'));
  if (extra.length) throw new Error(`${file}: unknown key ${extra.join(', ')} (use "merge" and "edits")`);
  if (data.edits !== undefined && !Array.isArray(data.edits)) throw new Error(`${file}: "edits" must be a list`);
  return data;
}
