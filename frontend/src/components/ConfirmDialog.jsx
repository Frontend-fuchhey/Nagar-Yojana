import React, { useEffect } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  RefreshCw,
  X,
} from 'lucide-react';

/**
 * Centered, blurred-backdrop confirmation and notice dialog
 * styled to match the Nagarयोजना Administrative Gateway theme.
 */
export default function ConfirmDialog({
  open,
  mode = 'confirm', // 'confirm' | 'notice'
  tone = 'danger', // 'danger' | 'success' | 'info'
  title,
  subtitle = 'Biratnagar Metropolitan City · Administrative Gateway',
  message,
  detail,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  loadingLabel = 'Processing...',
  loading = false,
  onConfirm,
  onClose,
}) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !loading) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, loading, onClose]);

  if (!open) return null;

  const toneStyles = {
    danger: {
      iconBox: 'bg-[#fff5f5] text-[#c4232d] border border-[#ffd6d6]',
      detailBox: 'bg-[#fff8f8] border-[#ffe0e0] text-[#a81c24]',
      detailIcon: 'text-[#c4232d]',
      confirmBtn: 'bg-[#c4232d] hover:bg-[#a81c24]',
      Icon: AlertTriangle,
    },
    success: {
      iconBox: 'bg-[#eefaf3] text-[#156947] border border-[#cfeedd]',
      detailBox: 'bg-[#f0fbf5] border-[#d1f2e0] text-[#156947]',
      detailIcon: 'text-[#156947]',
      confirmBtn: 'bg-[#156947] hover:bg-[#0f4f35]',
      Icon: CheckCircle2,
    },
    info: {
      iconBox: 'bg-[#eff6ff] text-[#0066cc] border border-[#dbeafe]',
      detailBox: 'bg-[#f5f9ff] border-[#dbeafe] text-[#0055b3]',
      detailIcon: 'text-[#0066cc]',
      confirmBtn: 'bg-[#0066cc] hover:bg-[#0055b3]',
      Icon: ShieldCheck,
    },
  };

  const styles = toneStyles[tone] || toneStyles.danger;
  const ToneIcon = styles.Icon;

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
      onClick={() => {
        if (!loading) onClose?.();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="action-confirm-dialog-title"
    >
      <div
        className="bg-white rounded-[22px] max-w-md w-full p-6 sm:p-7 border border-[#e0e0e0] shadow-[0_20px_50px_rgba(0,0,0,0.15)] relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          disabled={loading}
          aria-label="Close dialog"
          className="absolute top-5 right-5 w-8 h-8 rounded-full bg-[#f5f5f7] flex items-center justify-center text-[#7a7a7a] hover:text-[#1d1d1f] transition-colors cursor-pointer disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Icon & Heading */}
        <div className="flex items-center gap-3.5 pr-8 mb-3">
          <div
            className={`w-11 h-11 rounded-2xl flex items-center justify-center flex-shrink-0 ${styles.iconBox}`}
          >
            <ToneIcon className="w-5 h-5" />
          </div>
          <div>
            <h3
              id="action-confirm-dialog-title"
              className="text-lg font-semibold tracking-tight text-[#1d1d1f]"
            >
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-[#7a7a7a] mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="space-y-3.5 my-5 text-sm text-[#555555] leading-relaxed">
          {message && <p>{message}</p>}

          {detail && (
            <div
              className={`p-3.5 rounded-[12px] text-xs leading-relaxed border ${styles.detailBox}`}
            >
              <div className="flex items-start gap-2">
                <ToneIcon className={`w-4 h-4 flex-shrink-0 mt-0.5 ${styles.detailIcon}`} />
                <span>{detail}</span>
              </div>
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#f0f0f2]">
          {mode === 'confirm' && (
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 rounded-full text-xs font-semibold text-[#555555] hover:text-[#1d1d1f] bg-[#f5f5f7] hover:bg-[#ebebee] border border-[#e0e0e0] transition-colors cursor-pointer disabled:opacity-50"
            >
              {cancelLabel}
            </button>
          )}

          <button
            type="button"
            onClick={mode === 'confirm' ? onConfirm : onClose}
            disabled={loading}
            className={`inline-flex items-center gap-1.5 px-5 py-2 rounded-full text-xs font-semibold text-white transition-all shadow-sm cursor-pointer disabled:opacity-60 ${styles.confirmBtn}`}
          >
            {loading ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>{loadingLabel}</span>
              </>
            ) : (
              <span>{mode === 'confirm' ? confirmLabel : confirmLabel || 'OK'}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
