/**
 * Kerala Expansion customer tools now route to Kerala District Lookup.
 * Operator collector UI is not a visitor job (see §3.1).
 */
import { mountKeralaDistrictLookup, register as registerKerala } from './kerala-directory-full.js';

export function mountKeralaExpansion(root, tool) {
  mountKeralaDistrictLookup(root, { ...tool, title: 'Kerala District Lookup' });
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  registerKerala(handlers);
  handlers['Kerala Expansion — 10 Day Sprint'] = mountKeralaExpansion;
}
