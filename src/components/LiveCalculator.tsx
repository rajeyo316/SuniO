import { Calculator, Check, Pencil, Trash2, X } from 'lucide-react';
import {
  formatPaiseAmount,
  opSymbol,
  type LiveCalculationResult,
} from '../lib/liveCalculator';
import { formatCurrencyLabel } from '../lib/utils';

interface LiveCalculatorProps {
  calculation: LiveCalculationResult;
  currency: string;
  variant?: 'listening' | 'composer';
  editingStepId?: string | null;
  stepDraftValue?: string;
  onStepDraftChange?: (value: string) => void;
  onStartEditStep?: (stepId: string, initialValue: string) => void;
  onSaveEditStep?: (stepId: string) => void;
  onRemoveStep?: (stepId: string) => void;
}

export function LiveCalculator({
  calculation,
  currency,
  variant = 'listening',
  editingStepId = null,
  stepDraftValue = '',
  onStepDraftChange,
  onStartEditStep,
  onSaveEditStep,
  onRemoveStep,
}: LiveCalculatorProps) {
  if (!calculation.hasCalculation) {
    return null;
  }

  const displayCurrency = formatCurrencyLabel(currency);

  const formattedResult =
    calculation.mathResultPaise !== null
      ? calculation.items.length > 0 && calculation.mathSteps.length === 0
        ? `${displayCurrency} ${formatPaiseAmount(calculation.mathResultPaise)}`
        : formatPaiseAmount(calculation.mathResultPaise)
      : null;

  const expressionDisplay =
    calculation.mathEquation ||
    (calculation.items.length > 0
      ? calculation.items
          .map((item) => `${item.label} ${displayCurrency} ${formatPaiseAmount(item.amountPaise)}`)
          .join(' + ')
      : calculation.recognizedExpression);

  if (variant === 'composer') {
    return (
      <div
        data-testid="live-calculator"
        className="mb-2 rounded-xl bg-[#030304]/95 border border-[#121215] px-3.5 py-2.5 tabular-nums space-y-1.5"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 min-w-0">
            <Calculator className="w-3.5 h-3.5 text-[#87CEFA] shrink-0" />
            <span className="text-[13px] text-[#e4e6ed] truncate">
              {expressionDisplay}
            </span>
          </div>
          {formattedResult !== null && (
            <span className="text-[15px] font-medium text-[#87CEFA] shrink-0">
              {formattedResult}
            </span>
          )}
        </div>

        {calculation.mathSteps.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {calculation.mathSteps.map((step, idx) => {
              const stepText =
                idx === 0
                  ? formatPaiseAmount(step.amountPaise)
                  : `${opSymbol(step.operator)} ${formatPaiseAmount(step.amountPaise)}`;
              const isEditing = editingStepId === step.id;

              return (
                <span
                  key={step.id}
                  className="inline-flex items-center gap-1 rounded-md bg-[#050506] border border-[#121215] px-2 py-0.5 text-[11.5px] text-[#e4e6ed]"
                >
                  <span>{stepText}</span>
                  {step.label && (
                    <span className="text-[10.5px] text-[#52555e]">({step.label})</span>
                  )}

                  {isEditing ? (
                    <span className="inline-flex items-center gap-1">
                      <input
                        type="number"
                        step="any"
                        value={stepDraftValue}
                        onChange={(e) => onStepDraftChange?.(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            onSaveEditStep?.(step.id);
                          }
                        }}
                        className="w-14 bg-[#000000] border border-[#2F6BFF] rounded px-1 py-0.5 text-[11.5px] text-white focus:outline-none"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => onSaveEditStep?.(step.id)}
                        className="text-emerald-400 hover:text-emerald-300 cursor-pointer"
                        aria-label="Save step"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                    </span>
                  ) : (
                    <>
                      {onStartEditStep && (
                        <button
                          type="button"
                          onClick={() =>
                            onStartEditStep(step.id, formatPaiseAmount(step.amountPaise))
                          }
                          aria-label="Edit calculation step"
                          className="text-[#4b4e57] hover:text-white cursor-pointer"
                        >
                          <Pencil className="w-2.5 h-2.5" />
                        </button>
                      )}
                      {onRemoveStep && (
                        <button
                          type="button"
                          onClick={() => onRemoveStep(step.id)}
                          aria-label="Remove entry"
                          className="text-[#686c76] hover:text-red-400 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </>
                  )}
                </span>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="live-calculator"
      className="pt-3 border-t border-[#121215] text-left space-y-2.5 tabular-nums"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.1em] text-[#87CEFA]">
          <Calculator className="w-3.5 h-3.5" />
          Live Calculator
        </span>
        {formattedResult !== null && (
          <span className="text-[20px] font-medium text-white">{formattedResult}</span>
        )}
      </div>

      {calculation.mathEquation && (
        <div className="rounded-lg bg-[#050505] border border-[#121215] px-3 py-2 text-[14px] text-[#e4e6ed] font-medium">
          {calculation.mathEquation}
        </div>
      )}

      {!calculation.mathEquation && calculation.recognizedExpression && (
        <div className="rounded-lg bg-[#050505] border border-[#121215] px-3 py-2 text-[13.5px] text-[#d6d8df]">
          {calculation.recognizedExpression}
        </div>
      )}

      {calculation.mathSteps.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {calculation.mathSteps.map((step, idx) => {
            const stepText =
              idx === 0
                ? formatPaiseAmount(step.amountPaise)
                : `${opSymbol(step.operator)} ${formatPaiseAmount(step.amountPaise)}`;

            return (
              <div
                key={step.id}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#050506] border border-[#121215] px-2.5 py-1 text-[12px] text-[#d6d8df]"
              >
                <span>{stepText}</span>
                {step.label && (
                  <span className="text-[11px] text-[#52555e]">({step.label})</span>
                )}
                {editingStepId === step.id ? (
                  <span className="inline-flex items-center gap-1">
                    <input
                      type="number"
                      step="any"
                      value={stepDraftValue}
                      onChange={(e) => onStepDraftChange?.(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          onSaveEditStep?.(step.id);
                        }
                      }}
                      className="w-14 bg-[#000000] border border-[#2F6BFF] rounded px-1 py-0.5 text-[12px] text-white focus:outline-none"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={() => onSaveEditStep?.(step.id)}
                      className="text-emerald-400 hover:text-emerald-300 cursor-pointer"
                      aria-label="Save step"
                    >
                      <Check className="w-3 h-3" />
                    </button>
                  </span>
                ) : (
                  <>
                    {onStartEditStep && (
                      <button
                        type="button"
                        onClick={() =>
                          onStartEditStep(step.id, formatPaiseAmount(step.amountPaise))
                        }
                        aria-label="Edit calculation step"
                        className="text-[#4b4e57] hover:text-white cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    {onRemoveStep && (
                      <button
                        type="button"
                        onClick={() => onRemoveStep(step.id)}
                        aria-label="Remove calculation step"
                        className="text-[#4b4e57] hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {calculation.items.length > 0 && (
        <div className="text-[12.5px] text-[#52555e] flex flex-wrap gap-x-3 gap-y-1">
          {calculation.items.map((item) => (
            <span key={item.id}>
              {item.label}: {displayCurrency} {formatPaiseAmount(item.amountPaise)}
              {item.detail ? ` (${item.detail})` : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
