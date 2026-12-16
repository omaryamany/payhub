import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId?: string;
}

export function metaFromRequest(req: Request & { id?: string }): RequestMeta {
  return {
    ip: req.ip ?? null,
    userAgent: (req.headers['user-agent'] ?? '').toString().slice(0, 255) || null,
    requestId: req.id,
  };
}

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta =>
  metaFromRequest(ctx.switchToHttp().getRequest()),
);
