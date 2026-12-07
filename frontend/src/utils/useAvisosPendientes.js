import { useCallback, useEffect, useRef, useState } from 'react'
import { consultarAvisosPendientes, reconocerAvisos } from '../api/auth.js'
import { lotesAvisos } from './avisosNotificaciones.js'

export default function useAvisosPendientes(sesion) {
  const identidad = `${sesion?.tipo}:${sesion?.cuenta?.id}:${sesion?.token}`
  const habilitado = ['usuario', 'clinica', 'administrador'].includes(sesion?.tipo)
  const [estado, setEstado] = useState(null)
  const control = useRef(null)

  useEffect(() => {
    if (!habilitado) return undefined
    const c = { identidad, activo: true, secuencia: 0, escribiendo: 0 }
    control.current = c
    const guardar = res => {
      if (c.activo && Number.isInteger(res?.pendientes) && res.pendientes >= 0) {
        setEstado({ identidad, pendientes: res.pendientes })
      }
    }
    c.guardar = guardar
    c.actualizar = async () => {
      if (!c.activo || c.escribiendo) return
      const secuencia = ++c.secuencia
      try {
        const res = await consultarAvisosPendientes()
        if (c.activo && secuencia === c.secuencia) guardar(res)
      } catch { /* Conservar el último contador confirmado; nunca asumir cero. */ }
    }
    // Solo señales de invalidación: ni datos personales ni estado persistente local.
    try {
      c.canal = new BroadcastChannel('puntoax-avisos')
      c.canal.onmessage = () => c.actualizar()
    } catch { /* El refresco al enfocar y el sondeo siguen funcionando. */ }
    const refrescarVisible = () => {
      if (document.visibilityState !== 'hidden') c.actualizar()
    }
    window.addEventListener('focus', refrescarVisible)
    window.addEventListener('pageshow', refrescarVisible)
    window.addEventListener('online', refrescarVisible)
    document.addEventListener('visibilitychange', refrescarVisible)
    const intervalo = setInterval(refrescarVisible, 10000)
    c.actualizar()
    return () => {
      c.activo = false
      clearInterval(intervalo)
      c.canal?.close()
      window.removeEventListener('focus', refrescarVisible)
      window.removeEventListener('pageshow', refrescarVisible)
      window.removeEventListener('online', refrescarVisible)
      document.removeEventListener('visibilitychange', refrescarVisible)
    }
  }, [identidad, habilitado])

  const reconocer = useCallback(async avisos => {
    const c = control.current
    if (!c?.activo || c.identidad !== identidad) return
    ++c.secuencia // Una consulta anterior no puede deshacer el resultado de esta escritura.
    c.escribiendo++
    try {
      for (const lote of lotesAvisos(avisos)) {
        const res = await reconocerAvisos(lote)
        if (!c.activo) return
        c.guardar(res)
        c.canal?.postMessage('actualizar')
      }
    } finally {
      c.escribiendo--
      // Releer también tras fallos o confirmaciones perdidas, sin asumir el resultado.
      c.actualizar()
    }
  }, [identidad])

  return { pendientes: estado?.identidad === identidad ? estado.pendientes : 0, reconocer }
}
