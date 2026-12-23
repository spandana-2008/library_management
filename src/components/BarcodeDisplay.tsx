import { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';

interface BarcodeDisplayProps {
  value: string;
  height?: number;
  width?: number;
  displayValue?: boolean;
  className?: string;
}

export function BarcodeDisplay({
  value,
  height = 46,
  width = 1.6,
  displayValue = true,
  className = '',
}: BarcodeDisplayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current || !value.trim()) return;
    try {
      JsBarcode(svgRef.current, value.trim(), {
        format: 'CODE128',
        lineColor: '#0F172A',
        background: '#FFFFFF',
        width,
        height,
        displayValue,
        fontSize: 12,
        font: 'JetBrains Mono, monospace',
        margin: 6,
      });
    } catch {
      // Ignore invalid barcode characters during live typing
    }
  }, [value, height, width, displayValue]);

  if (!value.trim()) return null;

  return (
    <div className={`inline-block bg-white border border-slate-200 rounded-lg p-1.5 ${className}`}>
      <svg ref={svgRef} className="max-w-full h-auto" role="img" aria-label={`Barcode ${value}`} />
    </div>
  );
}
