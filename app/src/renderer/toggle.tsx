export function Toggle<T extends string>({
  title,
  names,
  value,
  set,
}: {
  title: string
  names: Record<T, string>
  value: T
  set: (value: T) => void
}) {
  return (
    <fieldset className="toggle" aria-label={title}>
      <legend>{title}</legend>
      {(Object.keys(names) as T[]).map((k) => (
        <button key={k} type="button" aria-pressed={k === value} onClick={() => set(k)}>
          {names[k]}
        </button>
      ))}
    </fieldset>
  )
}
