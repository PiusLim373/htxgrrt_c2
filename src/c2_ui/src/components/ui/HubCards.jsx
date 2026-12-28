// A page's opening choices as large cards. sections: [{ id, label, icon, text }]
export function HubCards({ sections, onPick }) {
  return (
    <div className="wf-hub">
      {sections.map(({ id, label, icon: Icon, text }) => (
        <button key={id} data-guide={`go.${id}`} className="wf-hub-card panel" onClick={() => onPick(id)}>
          <span className="wf-hub-icon"><Icon size={44} /></span>
          <span style={{ fontSize: 18, fontWeight: 600, color: 'var(--text-h)' }}>{label}</span>
          <span style={{ fontSize: 12.5, lineHeight: 1.6, maxWidth: 240 }}>{text}</span>
        </button>
      ))}
    </div>
  )
}
