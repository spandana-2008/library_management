interface StatusLabelProps {
  tone: 'blue' | 'green' | 'amber' | 'red' | 'slate';
  label: string;
}

const TONE_CLASSES: Record<StatusLabelProps['tone'], string> = {
  blue: 'text-blue-800 bg-blue-50',
  green: 'text-emerald-800 bg-emerald-50',
  amber: 'text-amber-800 bg-amber-50',
  red: 'text-red-800 bg-red-50',
  slate: 'text-slate-700 bg-slate-100',
};

export function StatusLabel({ tone, label }: StatusLabelProps) {
  return (
    <span
      className={`inline-block px-2 py-0.5 text-xs font-medium rounded whitespace-nowrap ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}
