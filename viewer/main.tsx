import { createRoot, type Root } from 'react-dom/client'
import css from '../src/editor/flow.css?inline'
import { FlowView, type Call } from './FlowView'

// One script a host page loads (Gem's Inspector reads it through its
// get_flow_viewer tool): window.FlowViewer.mount(element, call, { path }).

let style: HTMLStyleElement | null = null
const roots = new WeakMap<Element, Root>()

function mount(el: Element, call: Call, opts: { path?: string } = {}) {
  if (!style) {
    style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
  }
  let root = roots.get(el)
  if (!root) { root = createRoot(el); roots.set(el, root) }
  root.render(<FlowView key={opts.path ?? ''} call={call} initialPath={opts.path} />)
}

function unmount(el: Element) {
  roots.get(el)?.unmount()
  roots.delete(el)
}

;(window as unknown as { FlowViewer: unknown }).FlowViewer = { mount, unmount }
