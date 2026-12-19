import css from '../src/editor/flow.css?inline'
import { FlowView, type Call } from './FlowView'

// One script a host page loads (Gem's Inspector reads it through its
// get_flow_viewer tool): window.FlowViewer.mount(element, call, { path }).

let style: HTMLStyleElement | null = null
const views = new WeakMap<Element, { view: FlowView; call: Call; path?: string }>()

function mount(el: Element, call: Call, opts: { path?: string } = {}) {
  if (!style) {
    style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
  }
  const old = views.get(el)
  if (old && old.call === call && old.path === opts.path) return
  old?.view.destroy()
  views.set(el, { view: new FlowView(el, call, opts.path), call, path: opts.path })
}

function unmount(el: Element) {
  views.get(el)?.view.destroy()
  views.delete(el)
}

;(window as unknown as { FlowViewer: unknown }).FlowViewer = { mount, unmount }
