import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { isOriginAllowed } from '../../config/cors.js';
import { env } from '../../config/env.js';
import { AuthController } from './auth.controller.js';
import { requireAuth, optionalAuth } from '../../middleware/auth.middleware.js';

const router = Router();
router.use((req, res, next) => {
  const origin = req.get('origin');
  if (req.method !== 'GET' && origin && origin !== new URL(env.BETTER_AUTH_URL).origin && !isOriginAllowed(origin)) {
    return res.status(403).json({ success: false, message: 'This origin cannot modify your account.' });
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.is('application/x-www-form-urlencoded')) {
    return res.status(415).json({ success: false, message: 'Use JSON for authentication requests.' });
  }
  next();
});

const limitAuthAttempts = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Try again in a few minutes.' },
});
const limitEmailRequests = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many code requests. Try again in a few minutes.' },
});

router.post('/signup', limitEmailRequests, AuthController.signup);
router.post('/register', limitEmailRequests, AuthController.signup); // Alias
router.post('/verify-otp', limitAuthAttempts, AuthController.verifyOTP);
router.post('/resend-otp', limitEmailRequests, AuthController.resendOTP);
router.post('/forgot-password', limitEmailRequests, AuthController.forgotPassword);
router.post('/reset-password', limitAuthAttempts, AuthController.resetPassword);
router.post('/login', limitAuthAttempts, AuthController.login);
router.post('/logout', optionalAuth, AuthController.logout);
router.get('/me', requireAuth, AuthController.getMe);
router.post('/change-password', requireAuth, limitAuthAttempts, AuthController.changePassword);
router.patch('/password', requireAuth, limitAuthAttempts, AuthController.changePassword); // Alias
router.get('/sessions', requireAuth, AuthController.getSessions);
router.post('/sessions/revoke-others', requireAuth, AuthController.revokeOtherSessions);
router.delete('/sessions/revoke-others', requireAuth, AuthController.revokeOtherSessions);
router.delete('/sessions/:sessionId', requireAuth, AuthController.revokeSession);
router.post('/sessions/:sessionId/revoke', requireAuth, AuthController.revokeSession);
router.delete('/sessions', requireAuth, AuthController.revokeOtherSessions);

router.get('/account-management/owned-groups', requireAuth, AuthController.getOwnedGroupsForClosure);
router.post('/deactivate', requireAuth, limitAuthAttempts, AuthController.deactivateAccount);
router.post('/delete-account', requireAuth, limitAuthAttempts, AuthController.deleteAccount);
router.post('/delete', requireAuth, limitAuthAttempts, AuthController.deleteAccount); // Alias

// Two-Factor Authentication Management
router.get('/two-factor/status', requireAuth, AuthController.getTwoFactorStatus);
router.post('/two-factor/confirm-totp', requireAuth, AuthController.confirmTotp);
router.post('/two-factor/enable-otp', requireAuth, limitAuthAttempts, AuthController.enableEmailOtp);
router.post('/two-factor/disable-otp', requireAuth, limitAuthAttempts, AuthController.disableEmailOtp);
router.post('/two-factor/disable-totp', requireAuth, limitAuthAttempts, AuthController.disableTotp);
router.post('/two-factor/disable-all', requireAuth, limitAuthAttempts, AuthController.disableAllTwoFactor);

export const authRoutes = router;
export default authRoutes;

