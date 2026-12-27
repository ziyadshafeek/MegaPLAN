/**
 * Self Agent Shortcut — replaces the unconfigured Inception Labs customer tool.
 * Opens Self Agent from the desk. WS-INT wires register() into engines.
 *
 * Titles:
 *   - Self Agent Shortcut (replacement)
 *   - Inception Labs — Mercury Diffusion LLM (legacy registry title until WS-K)
 */
import { esc } from './kit.js';

function openSelfAgent() {
  const deskOpen = typeof window !== 'undefined' && (window.openApp || window.MegaPLAN?.openApp);
  if (typeof deskOpen === 'function') {
    deskOpen('self-agent');
    return;
  }
  location.assign('/self');
}

function mountSelfAgentShortcut(root, tool) {
  root.innerHTML = `
    <div class="tool-pane">
      <div class="tool-kicker">${esc(tool.category || 'OCR & AI')} · on this device</div>
      <h1>${esc(tool.title || 'Self Agent Shortcut')}</h1>
      <p class="lede">Opens Self Agent so you can build wiki pages with your own provider key in this browser.</p>
      <div class="panel">
        <p class="note">Key stays in this tab and is sent only to the provider URL you enter.</p>
        <div class="button-row">
          <button class="btn primary" id="open-self" type="button">Open Self Agent</button>
          <a class="btn secondary" href="/self">Open /self</a>
          <a class="btn ghost" href="/agent/?mode=self">Open /agent/?mode=self</a>
        </div>
        <ol class="steps" id="tool-out">
          <li>Open Self Agent.</li>
          <li>Enter base URL ending in <code>/v1</code>, model id, and key.</li>
          <li>Run a prompt. Preview checks run in the window on the right.</li>
          <li>Pages save on this device. Deploy needs an operator write token.</li>
        </ol>
      </div>
    </div>`;
  root.querySelector('#open-self').onclick = openSelfAgent;
}

/** @param {Record<string, Function>} handlers */
export function register(handlers) {
  handlers['Self Agent Shortcut'] = (root, tool) => mountSelfAgentShortcut(root, tool);
  handlers['Inception Labs — Mercury Diffusion LLM'] = (root, tool) =>
    mountSelfAgentShortcut(root, { ...tool, title: 'Self Agent Shortcut' });
}

export { mountSelfAgentShortcut, openSelfAgent };
