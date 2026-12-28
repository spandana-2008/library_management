interface StatusLabelProps {
  tone: 'blue' | 'green' | 'amber' | 'red' | 'slate';
  label: string;
}

const TONE_CLASSES: Record<StatusLabelProps['tone'], string> = {
  blue: 'text-blue-700',
  green: 'text-emerald-700',
  amber: 'text-amber-700',
  red: 'text-red-700',
  slate: 'text-slate-600',
};

export function StatusLabel({ tone, label }: StatusLabelProps) {
  return (
    <span className={`inline-block text-xs font-semibold whitespace-nowrap ${TONE_CLASSES[tone]}`}>
      {label}
    </span>
  );
}
