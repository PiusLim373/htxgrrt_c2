// What the operator chose at an intervention, and why
export function Resolution({ how, why }) {
  return (
    <span className="ms-res">
      <span>Resolution</span><b>{how}</b>
      <span>Reason</span>{why ? <b>{why}</b> : <i>Not given</i>}
    </span>
  )
}
