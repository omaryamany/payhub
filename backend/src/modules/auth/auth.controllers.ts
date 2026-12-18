import { AgentSignupService, EGYPT_GOVERNORATES } from '../agents/agent-signup.service';
import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { isProd } from '../../config/env';
import {
  AdminAuth, AgentAuth, AllowPasswordChange, AllowSetup, CurrentAdmin, CurrentAgent, Signed,
  type AdminPrincipal, type AgentPrincipal,
} from '../../common/auth/guards';
import { AppError, Errors, ZodPipe } from '../../common/errors/errors';
import { Meta, type RequestMeta } from '../../common/http/request-meta';
import { AdminAuthService } from './admin-auth.service';
import { AgentAuthService } from './agent-auth.service';

const REFRESH_COOKIE = 'payhub_rt';
const COOKIE_PATH = '/api/admin/auth';

// --------------------------------------------------------------------- admin
const LoginBody = z.object({ email: z.string().email().max(190), password: z.string().min(1).max(128) }).strict();
const TotpBody = z.object({ mfaToken: z.string().max(2048), code: z.string().regex(/^[0-9]{6}$/) }).strict();
const CodeBody = z.object({ code: z.string().regex(/^[0-9]{6}$/) }).strict();
const DisableTwoFactorBody = z.object({ password: z.string().min(1).max(128), code: z.string().regex(/^[0-9]{6}$/) }).strict();
const ChangePasswordBody = z.object({ currentPassword: z.string().max(128), newPassword: z.string().max(128) }).strict();

/** حماية CSRF للنقاط اللي بتعتمد على الكوكي: لازم هيدر مخصص (المتصفح ما يبعتهوش من موقع تاني بدون إذن CORS) */
function assertCsrfHeader(req: Request) {
  if (req.headers['x-requested-with'] !== 'payhub-admin') throw new AppError(403, 'CSRF', 'طلب مرفوض');
}

@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async login(@Body(new ZodPipe(LoginBody)) b: z.infer<typeof LoginBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.login(b.email, b.password, meta);
    return r.next === 'DONE' ? this.withCookie(res, r) : r;
  }

  @Post('totp/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async verify(@Body(new ZodPipe(TotpBody)) b: z.infer<typeof TotpBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return this.withCookie(res, await this.auth.verifyTotp(b.mfaToken, b.code, false, meta));
  }

  @Post('totp/setup')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async setup(@Body(new ZodPipe(TotpBody)) b: z.infer<typeof TotpBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return this.withCookie(res, await this.auth.verifyTotp(b.mfaToken, b.code, true, meta));
  }

  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async refresh(@Req() req: Request, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    assertCsrfHeader(req);
    const token = req.cookies?.[REFRESH_COOKIE];
    if (!token) throw Errors.unauthorized();
    try {
      return this.withCookie(res, await this.auth.refresh(token, meta));
    } catch (e) {
      res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
      throw e;
    }
  }

  @Post('logout')
  @HttpCode(204)
  @AdminAuth()
  @AllowPasswordChange()
  async logout(@Req() req: Request, @CurrentAdmin() admin: AdminPrincipal, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    assertCsrfHeader(req);
    await this.auth.logout(admin.sessionId, admin.id, meta);
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  @Get('me')
  @AdminAuth()
  @AllowPasswordChange()
  me(@CurrentAdmin() admin: AdminPrincipal) {
    return this.auth.me(admin.id, admin.perms);
  }

  @Post('change-password')
  @HttpCode(204)
  @AdminAuth()
  @AllowPasswordChange()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async changePassword(@Body(new ZodPipe(ChangePasswordBody)) b: z.infer<typeof ChangePasswordBody>, @CurrentAdmin() admin: AdminPrincipal, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    await this.auth.changePassword(admin.id, b.currentPassword, b.newPassword, meta);
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  // ---- التحقق الثنائي (اختياري) من صفحة "حسابي"
  @Post('2fa/start')
  @HttpCode(200)
  @AdminAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  startTwoFactor(@CurrentAdmin() admin: AdminPrincipal) {
    return this.auth.startTwoFactor(admin.id);
  }

  @Post('2fa/enable')
  @HttpCode(204)
  @AdminAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  enableTwoFactor(@Body(new ZodPipe(CodeBody)) b: z.infer<typeof CodeBody>, @CurrentAdmin() admin: AdminPrincipal, @Meta() meta: RequestMeta) {
    return this.auth.enableTwoFactor(admin.id, b.code, meta);
  }

  @Post('2fa/disable')
  @HttpCode(204)
  @AdminAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  disableTwoFactor(@Body(new ZodPipe(DisableTwoFactorBody)) b: z.infer<typeof DisableTwoFactorBody>, @CurrentAdmin() admin: AdminPrincipal, @Meta() meta: RequestMeta) {
    return this.auth.disableTwoFactor(admin.id, b.password, b.code, meta);
  }

  /** الـ refresh token بيتحط في كوكي httpOnly (الجافاسكريبت ما يقدرش يقراه) وما بيرجعش في الـ body */
  private withCookie<T extends { refreshToken: string; refreshExpiresAt: Date }>(res: Response, r: T) {
    res.cookie(REFRESH_COOKIE, r.refreshToken, {
      httpOnly: true, secure: isProd(), sameSite: 'strict', path: COOKIE_PATH, expires: r.refreshExpiresAt,
    });
    const { refreshToken: _rt, refreshExpiresAt: _e, ...rest } = r;
    return rest;
  }
}

// --------------------------------------------------------------------- agent
const phone = z.string().regex(/^01[0125][0-9]{8}$/);
const AgentLoginBody = z.object({
  phone,
  password: z.string().min(1).max(128),
  deviceUid: z.string().uuid(),
  publicKey: z.string().min(40).max(64),
  model: z.string().max(120).optional(),
  osVersion: z.string().max(60).optional(),
  appVersion: z.string().max(30).optional(),
}).strict();
const OtpBody = z.object({ challengeId: z.number().int().positive(), code: z.string().regex(/^[0-9]{6}$/), deviceUid: z.string().uuid() }).strict();
const RefreshBody = z.object({ refreshToken: z.string().min(20).max(200), deviceUid: z.string().uuid() }).strict();
const SetupBody = z.object({ newPassword: z.string().max(128), pin: z.string().regex(/^[0-9]{6}$/) }).strict();
const ChangePinBody = z.object({ currentPin: z.string().regex(/^[0-9]{6}$/), newPin: z.string().regex(/^[0-9]{6}$/) }).strict();

// --------------------------------------------------------------------- تسجيل تاجر جديد من التطبيق
const SignupStartBody = z.object({ phone }).strict();
const SignupVerifyBody = z.object({ challengeId: z.number().int().positive(), phone, code: z.string().regex(/^[0-9]{6}$/) }).strict();
const SignupCompleteBody = z.object({
  signupToken: z.string().min(20).max(100),
  phone,
  shopName: z.string().trim().min(2).max(150),
  ownerName: z.string().trim().min(5).max(150).refine((v) => v.split(/\s+/).length >= 2, 'اكتب الاسم ثنائي على الأقل'),
  nationalId: z.string().regex(/^[0-9]{14}$/),
  governorate: z.enum(EGYPT_GOVERNORATES),
  city: z.string().trim().min(2).max(80),
  address: z.string().trim().max(300).optional(),
}).strict();

@Controller('agent/v1/signup')
export class AgentSignupController {
  constructor(private readonly signup: AgentSignupService) {}

  @Post('start')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  start(@Body(new ZodPipe(SignupStartBody)) b: z.infer<typeof SignupStartBody>, @Meta() meta: RequestMeta) {
    return this.signup.start(b.phone, meta);
  }

  @Post('verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  verify(@Body(new ZodPipe(SignupVerifyBody)) b: z.infer<typeof SignupVerifyBody>) {
    return this.signup.verify(b.challengeId, b.phone, b.code);
  }

  @Post('complete')
  @HttpCode(201)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  complete(@Body(new ZodPipe(SignupCompleteBody)) b: z.infer<typeof SignupCompleteBody>, @Meta() meta: RequestMeta) {
    return this.signup.complete(b, meta);
  }
}

@Controller('agent/v1/auth')
export class AgentAuthController {
  constructor(private readonly auth: AgentAuthService) {}

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  login(@Body(new ZodPipe(AgentLoginBody)) b: z.infer<typeof AgentLoginBody>, @Meta() meta: RequestMeta) {
    const { phone: p, password, ...device } = b;
    return this.auth.login(p, password, device, meta);
  }

  @Post('verify-otp')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  verify(@Body(new ZodPipe(OtpBody)) b: z.infer<typeof OtpBody>, @Meta() meta: RequestMeta) {
    return this.auth.verifyOtp(b.challengeId, b.code, b.deviceUid, meta);
  }

  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  refresh(@Body(new ZodPipe(RefreshBody)) b: z.infer<typeof RefreshBody>, @Meta() meta: RequestMeta) {
    return this.auth.refresh(b.refreshToken, b.deviceUid, meta);
  }

  @Post('setup')
  @HttpCode(200)
  @AgentAuth()
  @AllowSetup()
  @Signed()
  setup(@Body(new ZodPipe(SetupBody)) b: z.infer<typeof SetupBody>, @CurrentAgent() agent: AgentPrincipal, @Meta() meta: RequestMeta) {
    return this.auth.completeSetup(agent.id, b.newPassword, b.pin, agent.sessionId, agent.deviceId, meta);
  }

  @Post('change-pin')
  @HttpCode(204)
  @AgentAuth()
  @Signed()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async changePin(@Body(new ZodPipe(ChangePinBody)) b: z.infer<typeof ChangePinBody>, @CurrentAgent() agent: AgentPrincipal, @Meta() meta: RequestMeta) {
    await this.auth.changePin(agent.id, b.currentPin, b.newPin, meta);
  }

  @Post('logout')
  @HttpCode(204)
  @AgentAuth()
  @AllowSetup()
  async logout(@CurrentAgent() agent: AgentPrincipal) {
    await this.auth.logout(agent.sessionId);
  }
}
