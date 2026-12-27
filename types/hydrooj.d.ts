declare module 'hydrooj' {
  export type Context = any;
  export const db: any;
  export const definePlugin: <T = any>(args: {
    name?: string;
    apply: (ctx: Context, config: T) => void | Promise<void>;
    schema?: any;
    Config?: any;
    inject?: any;
  }) => any;
  export class Handler {
    args: Record<string, any>;
    ctx: any;
    domain: any;
    request: any;
    response: any;
    session: any;
    UiContext: any;
    user: any;
    url(name: string, ...kwargsList: Record<string, any>[]): string;
  }
  export const Schema: any;
  export const PERM: Record<string, bigint>;
  export const PRIV: Record<string, bigint>;
  export const DomainModel: any;
  export const STATUS: Record<string, number>;
  export const STATUS_TEXTS: Record<number, string>;
  export const RecordModel: any;
  export const ProblemModel: any;
  export const ContestModel: any;
  export const TrainingModel: any;
  export const UserModel: any;
  export const MessageModel: any;
  export const Types: Record<string, any>;
  export const nanoid: () => string;
  export class ValidationError extends Error {}
  export class ForbiddenError extends Error {}
  export class NotFoundError extends Error {}
}
