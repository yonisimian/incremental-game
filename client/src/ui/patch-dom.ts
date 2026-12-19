/**
 * Update a live subtree to match freshly rendered markup, keeping the existing
 * elements wherever the new markup has the same element in the same place.
 *
 * A panel that re-renders by assigning `innerHTML` swaps every button for a new
 * one. A click whose pointerdown landed on the old button and whose pointerup
 * lands on the new one is then dispatched to their common ancestor, not to
 * either button, so a delegated `closest('button')` handler never sees it and
 * the click is silently lost. Prices and affordability change many times a
 * second while resources climb, which is exactly when a player clicks Buy.
 * Patching in place keeps each button's identity, so an in-flight click lands.
 *
 * Two nodes match when they are the same node type and, for elements, the same
 * tag with the same `keyAttr` value (absent on both counts as equal). A keyed
 * list such as the generator cards then never morphs one card into another when
 * a card appears or disappears in the middle: the mismatch is replaced instead.
 * Anything that doesn't match is replaced; surplus old nodes are removed.
 */
export function patchChildren(target: Element, html: string, keyAttr = 'data-key'): void {
  const template = document.createElement('template')
  template.innerHTML = html
  syncChildren(target, template.content, keyAttr)
}

function syncChildren(target: Node, source: Node, keyAttr: string): void {
  // Snapshot first: appending or replacing moves nodes out of `source`.
  const incoming = [...source.childNodes]
  let current = target.firstChild
  for (const next of incoming) {
    if (!current) {
      target.appendChild(next)
    } else if (matches(current, next, keyAttr)) {
      syncNode(current, next, keyAttr)
      current = current.nextSibling
    } else {
      const after = current.nextSibling
      target.replaceChild(next, current)
      current = after
    }
  }
  while (current) {
    const after = current.nextSibling
    target.removeChild(current)
    current = after
  }
}

function matches(a: Node, b: Node, keyAttr: string): boolean {
  if (a.nodeType !== b.nodeType) return false
  if (!(a instanceof Element) || !(b instanceof Element)) return true
  return a.tagName === b.tagName && a.getAttribute(keyAttr) === b.getAttribute(keyAttr)
}

function syncNode(node: Node, next: Node, keyAttr: string): void {
  if (!(node instanceof Element) || !(next instanceof Element)) {
    if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue
    return
  }
  for (const { name } of [...node.attributes]) {
    if (!next.hasAttribute(name)) node.removeAttribute(name)
  }
  for (const { name, value } of next.attributes) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value)
  }
  syncChildren(node, next, keyAttr)
}
