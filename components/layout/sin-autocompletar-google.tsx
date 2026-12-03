'use client'

// Chrome / Google Pay ofrecían direcciones, mails y TARJETAS en casillas del ERP
// (localidad, número de cheque…): un clic y se cargaba un dato personal. Chrome
// ignora autocomplete="off", pero no autocompleta casillas con un valor que no
// reconoce. Esto se lo pone a TODAS las casillas del sistema (también a las que
// aparecen después), salvo las de usuario y contraseña del login.

import { useEffect } from 'react'

const VALOR = 'gm-sin-autocompletar'
const RESPETAR = new Set(['username', 'current-password', 'new-password', 'one-time-code'])
const TIPOS_SIN_TEXTO = new Set(['checkbox', 'radio', 'file', 'hidden', 'button', 'submit', 'reset', 'image', 'range', 'color'])

function marcar(el: Element) {
  if (el instanceof HTMLInputElement) {
    if (TIPOS_SIN_TEXTO.has(el.type) || el.type === 'password') return
  } else if (!(el instanceof HTMLTextAreaElement)) return
  const actual = (el.getAttribute('autocomplete') || '').trim().toLowerCase()
  if (actual === VALOR || RESPETAR.has(actual)) return
  el.setAttribute('autocomplete', VALOR)
  el.setAttribute('data-1p-ignore', '')
  el.setAttribute('data-lpignore', 'true')
}

function recorrer(raiz: ParentNode) {
  if (raiz instanceof Element && raiz.matches('input,textarea')) marcar(raiz)
  raiz.querySelectorAll?.('input,textarea').forEach(marcar)
}

export function SinAutocompletarGoogle() {
  useEffect(() => {
    recorrer(document)
    const obs = new MutationObserver((cambios) => {
      for (const c of cambios) {
        if (c.type === 'attributes') marcar(c.target as Element)
        else c.addedNodes.forEach((n) => { if (n.nodeType === 1) recorrer(n as Element) })
      }
    })
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['autocomplete', 'type'] })
    return () => obs.disconnect()
  }, [])
  return null
}
