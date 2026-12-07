import { useId, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import './CampoPassword.css'

export default function CampoPassword({ id, etiqueta = 'contraseña', ...props }) {
  const generado = useId()
  const referencia = id || generado
  const [visible, setVisible] = useState(false)
  return <div className="campo-password">
    <input {...props} id={referencia} type={visible ? 'text' : 'password'} />
    <button type="button" className="campo-password-toggle" disabled={props.disabled}
      aria-label={`${visible ? 'Ocultar' : 'Mostrar'} ${etiqueta}`} aria-controls={referencia}
      aria-pressed={visible} onClick={() => setVisible((valor) => !valor)}>
      {visible ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
    </button>
  </div>
}
