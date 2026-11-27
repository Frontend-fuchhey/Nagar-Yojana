import React, { useState } from 'react';
import {
  ArrowLeft,
  KeyRound,
  LogOut,
  Mail,
  Phone,
  Building2,
  Calendar,
  Eye,
  EyeOff,
  Check,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';

/**
 * Executive Profile Page
 * Shows Ward Executive details, an Update Password section, and Sign Out.
 */
export default function ExecutiveProfileView({
  userProfile,
  userEmail,
  roleLabel = 'Authorized Ward Executive',
  onBack,
  onUpdatePassword,
  onSignOut,
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'success' | 'error', text }

  const displayName = userProfile?.displayName || userProfile?.fullName || 'Ward Executive';
  const initials = displayName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  const hasCurrentPassword = currentPassword.trim().length > 0;
  const hasUpperAndLower = /[A-Z]/.test(newPassword) && /[a-z]/.test(newPassword);
  const hasNumber = /\d/.test(newPassword);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(newPassword);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const canSubmit =
    hasCurrentPassword &&
    newPassword.length >= 6 &&
    hasUpperAndLower &&
    hasNumber &&
    hasSymbol &&
    passwordsMatch &&
    !updating;

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setFeedback(null);

    if (!hasCurrentPassword) {
      setFeedback({ type: 'error', text: 'Please enter your current password to continue.' });
      return;
    }
    if (!hasUpperAndLower) {
      setFeedback({ type: 'error', text: 'Password must contain both capital and small letters.' });
      return;
    }
    if (!hasNumber) {
      setFeedback({ type: 'error', text: 'Password must contain at least one number.' });
      return;
    }
    if (!hasSymbol) {
      setFeedback({ type: 'error', text: 'Password must contain at least one symbol (e.g. @, #, $, !).' });
      return;
    }
    if (newPassword.length < 6) {
      setFeedback({ type: 'error', text: 'Password must be at least 6 characters long.' });
      return;
    }
    if (!passwordsMatch) {
      setFeedback({ type: 'error', text: 'Passwords do not match. Please re-enter to confirm.' });
      return;
    }
    if (currentPassword === newPassword) {
      setFeedback({ type: 'error', text: 'New password must be different from your current password.' });
      return;
    }

    setUpdating(true);
    try {
      await onUpdatePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFeedback({
        type: 'success',
        text: 'Your password has been updated securely. Use this new password the next time you sign in.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Failed to update password. Please try again.',
      });
    } finally {
      setUpdating(false);
    }
  };

  return (
    <section className="max-w-3xl mx-auto space-y-6">
      {/* Back Button */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[#1d1d1f] bg-white hover:bg-[#f5f5f7] border border-[#e0e0e0] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[#7a7a7a]" />
          <span>Back to Workspace</span>
        </button>
      </div>

      {/* Executive Profile Summary Card */}
      <div className="bg-white border border-[#e0e0e0] rounded-[18px] p-6 sm:p-7 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-full bg-[#1d1d1f] text-white flex items-center justify-center text-lg font-semibold flex-shrink-0 shadow-xs">
              {initials}
            </div>
            <div>
              <p className="text-xs font-semibold text-[#156947]">
                {roleLabel}
              </p>
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#1d1d1f]">
                {displayName}
              </h1>
              <p className="text-xs text-[#7a7a7a] mt-0.5">
                Ward {userProfile?.wardNumber || '—'} · Biratnagar Metropolitan City
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold text-[#c4232d] bg-[#fff5f5] hover:bg-[#ffe9e9] border border-[#ffd6d6] transition-colors cursor-pointer self-start sm:self-center"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4 border-t border-[#f0f0f2] text-xs">
          <div className="flex items-center gap-2.5 p-3 rounded-[12px] bg-[#fafafc] border border-[#eceef2]">
            <Mail className="w-4 h-4 text-[#7a7a7a] flex-shrink-0" />
            <div className="min-w-0">
              <span className="block text-[11px] text-[#7a7a7a]">Email Address</span>
              <span className="font-medium text-[#1d1d1f] truncate block">{userEmail}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 p-3 rounded-[12px] bg-[#fafafc] border border-[#eceef2]">
            <Building2 className="w-4 h-4 text-[#7a7a7a] flex-shrink-0" />
            <div className="min-w-0">
              <span className="block text-[11px] text-[#7a7a7a]">Assigned Jurisdiction</span>
              <span className="font-medium text-[#1d1d1f] block">
                Ward {userProfile?.wardNumber ? String(userProfile.wardNumber).padStart(2, '0') : '—'}
              </span>
            </div>
          </div>

          {userProfile?.phone && (
            <div className="flex items-center gap-2.5 p-3 rounded-[12px] bg-[#fafafc] border border-[#eceef2]">
              <Phone className="w-4 h-4 text-[#7a7a7a] flex-shrink-0" />
              <div className="min-w-0">
                <span className="block text-[11px] text-[#7a7a7a]">Contact Phone</span>
                <span className="font-medium text-[#1d1d1f] block">{userProfile.phone}</span>
              </div>
            </div>
          )}

          {userProfile?.servicePeriod && (
            <div className="flex items-center gap-2.5 p-3 rounded-[12px] bg-[#fafafc] border border-[#eceef2]">
              <Calendar className="w-4 h-4 text-[#7a7a7a] flex-shrink-0" />
              <div className="min-w-0">
                <span className="block text-[11px] text-[#7a7a7a]">Service Period</span>
                <span className="font-medium text-[#1d1d1f] block">{userProfile.servicePeriod}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Update Password Card */}
      <div className="bg-white border border-[#e0e0e0] rounded-[18px] p-6 sm:p-7 shadow-sm space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#eefaf3] text-[#156947] border border-[#cfeedd] flex items-center justify-center flex-shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#1d1d1f] tracking-tight">
              Update Password
            </h2>
            <p className="text-xs text-[#7a7a7a]">
              Change your account password to keep your executive portal secure.
            </p>
          </div>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-[12px] text-xs font-medium flex items-start gap-2 border ${
              feedback.type === 'success'
                ? 'bg-[#eefaf3] text-[#156947] border-[#cfeedd]'
                : 'bg-[#fff5f5] text-[#c4232d] border-[#ffd6d6]'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <form onSubmit={handlePasswordSubmit} className="space-y-4" autoComplete="off">
          {/* Current Password */}
          <div>
            <label
              htmlFor="profile-current-password"
              className="block text-xs font-semibold text-[#333333] mb-1.5"
            >
              Current Password <span className="text-[#c4232d]">*</span>
            </label>
            <div className="relative">
              <input
                id="profile-current-password"
                type={showCurrentPassword ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (feedback) setFeedback(null);
                }}
                placeholder="Enter your current password"
                autoComplete="current-password"
                disabled={updating}
                className="w-full bg-[#fafafc] border border-[#e0e0e0] rounded-[11px] pl-3.5 pr-10 py-2.5 text-sm text-[#1d1d1f] focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#156947] focus:border-transparent transition-all disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPassword((v) => !v)}
                aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7a7a7a] hover:text-[#1d1d1f] cursor-pointer"
              >
                {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="profile-new-password"
                className="block text-xs font-semibold text-[#333333] mb-1.5"
              >
                New Password
              </label>
              <div className="relative">
                <input
                  id="profile-new-password"
                  type={showNewPassword ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (feedback) setFeedback(null);
                  }}
                  placeholder="Enter new password"
                  autoComplete="new-password"
                  disabled={updating}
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

            <div>
              <label
                htmlFor="profile-confirm-password"
                className="block text-xs font-semibold text-[#333333] mb-1.5"
              >
                Confirm Password
              </label>
              <div className="relative">
                <input
                  id="profile-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (feedback) setFeedback(null);
                  }}
                  placeholder="Re-enter new password"
                  autoComplete="new-password"
                  disabled={updating}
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
          </div>

          {/* Live Requirements Checklist */}
          <div className="p-3 rounded-[12px] bg-[#fafafc] border border-[#eceef2] grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <div className={`flex items-center gap-2 ${hasUpperAndLower ? 'text-[#156947] font-medium' : 'text-[#7a7a7a]'}`}>
              <Check className={`w-3.5 h-3.5 flex-shrink-0 ${hasUpperAndLower ? 'opacity-100' : 'opacity-35'}`} />
              <span>Capital & small letters</span>
            </div>
            <div className={`flex items-center gap-2 ${hasNumber ? 'text-[#156947] font-medium' : 'text-[#7a7a7a]'}`}>
              <Check className={`w-3.5 h-3.5 flex-shrink-0 ${hasNumber ? 'opacity-100' : 'opacity-35'}`} />
              <span>Contains a number</span>
            </div>
            <div className={`flex items-center gap-2 ${hasSymbol ? 'text-[#156947] font-medium' : 'text-[#7a7a7a]'}`}>
              <Check className={`w-3.5 h-3.5 flex-shrink-0 ${hasSymbol ? 'opacity-100' : 'opacity-35'}`} />
              <span>Contains a symbol</span>
            </div>
          </div>

          <div className="flex items-center justify-end pt-2 border-t border-[#f0f0f2]">
            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full text-xs font-semibold text-white bg-[#156947] hover:bg-[#0f4f35] transition-all shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {updating ? (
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
    </section>
  );
}
