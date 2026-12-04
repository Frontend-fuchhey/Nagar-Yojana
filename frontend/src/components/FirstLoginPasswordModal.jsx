import React, { useState } from 'react';
import {
  KeyRound,
  Eye,
  EyeOff,
  Check,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';

/**
 * Mandatory First-Login Password Update Modal
 * Displayed on a blurred backdrop for Ward Executives and Civic Contractors
 * when signing in with a temporary system-generated password.
 */
export default function FirstLoginPasswordModal({
  open,
  userEmail,
  userRole,
  onSubmitPassword,
  notice,
}) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const hasUpperAndLower = /[A-Z]/.test(newPassword) && /[a-z]/.test(newPassword);
  const hasNumber = /\d/.test(newPassword);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(newPassword);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const canSubmit =
    newPassword.length >= 6 &&
    hasUpperAndLower &&
    hasNumber &&
    hasSymbol &&
    passwordsMatch &&
    !submitting;

  const roleLabel =
    userRole === 'CONTRACTOR'
      ? 'Civic Contractor'
      : userRole === 'WARD_EXEC'
      ? 'Ward Executive'
      : 'Municipal Staff';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!hasUpperAndLower) {
      setError('Password must contain both capital and small letters.');
      return;
    }
    if (!hasNumber) {
      setError('Password must include at least one number.');
      return;
    }
    if (!hasSymbol) {
      setError('Password must include at least one symbol (e.g. @, #, $, !).');
      return;
    }
    if (newPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (!passwordsMatch) {
      setError('Passwords do not match. Please re-enter to confirm.');
      return;
    }

    setSubmitting(true);
    try {
      await onSubmitPassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err?.message || 'Could not update password. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-black/45 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-login-password-title"
    >
      <div className="bg-white rounded-[22px] max-w-md w-full p-6 sm:p-7 border border-[#e0e0e0] shadow-[0_24px_60px_rgba(0,0,0,0.2)] relative">
        {/* Header */}
        <div className="flex items-center gap-3.5 mb-4">
          <div className="w-11 h-11 rounded-2xl bg-[#eefaf3] text-[#156947] border border-[#cfeedd] flex items-center justify-center flex-shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3
              id="first-login-password-title"
              className="text-lg font-semibold tracking-tight text-[#1d1d1f]"
            >
              Create Your New Password
            </h3>
            <p className="text-xs text-[#7a7a7a] truncate mt-0.5">
              {roleLabel} · {userEmail}
            </p>
          </div>
        </div>

        {/* Security Notice */}
        <div className="p-3.5 rounded-[12px] bg-[#f5f9ff] border border-[#dbeafe] text-xs text-[#1e3a5f] leading-relaxed flex items-start gap-2.5 mb-5">
          <ShieldCheck className="w-4 h-4 text-[#0066cc] flex-shrink-0 mt-0.5" />
          <span>
            {notice ||
              'You signed in using a temporary password. For your account security, please set a personal password before accessing the portal.'}
          </span>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4" autoComplete="off">
          {/* New Password */}
          <div>
            <label
              htmlFor="first-login-new-password"
              className="block text-xs font-semibold text-[#333333] mb-1.5"
            >
              New Password
            </label>
            <div className="relative">
              <input
                id="first-login-new-password"
                type={showNewPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Enter a strong new password"
                autoComplete="new-password"
                autoFocus
                disabled={submitting}
                className="w-full bg-[#fafafc] border border-[#e0e0e0] rounded-[11px] pl-3.5 pr-10 py-2.5 text-sm text-[#1d1d1f] focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#156947] focus:border-transparent transition-all disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((v) => !v)}
                aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7a7a7a] hover:text-[#1d1d1f] cursor-pointer"
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Confirm Password */}
          <div>
            <label
              htmlFor="first-login-confirm-password"
              className="block text-xs font-semibold text-[#333333] mb-1.5"
            >
              Confirm Password
            </label>
            <div className="relative">
              <input
                id="first-login-confirm-password"
                type={showConfirmPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Re-enter your new password"
                autoComplete="new-password"
                disabled={submitting}
                className="w-full bg-[#fafafc] border border-[#e0e0e0] rounded-[11px] pl-3.5 pr-10 py-2.5 text-sm text-[#1d1d1f] focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#156947] focus:border-transparent transition-all disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((v) => !v)}
                aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7a7a7a] hover:text-[#1d1d1f] cursor-pointer"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Live Requirements Checklist */}
          <div className="p-3 rounded-[12px] bg-[#fafafc] border border-[#eceef2] space-y-1.5 text-xs">
            <div className={`flex items-center gap-2 ${hasUpperAndLower ? 'text-[#156947] font-medium' : 'text-[#7a7a7a]'}`}>
              <Check className={`w-3.5 h-3.5 ${hasUpperAndLower ? 'opacity-100' : 'opacity-35'}`} />
              <span>Contains both capital and small letters</span>
            </div>
            <div className={`flex items-center gap-2 ${hasNumber ? 'text-[#156947] font-medium' : 'text-[#7a7a7a]'}`}>
              <Check className={`w-3.5 h-3.5 ${hasNumber ? 'opacity-100' : 'opacity-35'}`} />
              <span>Contains a number</span>
            </div>
            <div className={`flex items-center gap-2 ${hasSymbol ? 'text-[#156947] font-medium' : 'text-[#7a7a7a]'}`}>
              <Check className={`w-3.5 h-3.5 ${hasSymbol ? 'opacity-100' : 'opacity-35'}`} />
              <span>Contains a symbol (e.g. @, #, $, !)</span>
            </div>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="p-3 rounded-[12px] bg-[#fff5f5] border border-[#ffd6d6] text-xs text-[#c4232d] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Footer Action */}
          <div className="flex items-center justify-end pt-3 border-t border-[#f0f0f2]">
            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full text-xs font-semibold text-white bg-[#156947] hover:bg-[#0f4f35] transition-all shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Updating Password...</span>
                </>
              ) : (
                <span>Update Password</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
