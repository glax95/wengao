/**
 * 前后端共用契约。后端返回与前端消费必须是同一份类型，禁止各写一份。
 */
export interface ProfileDTO {
  id: string;
  email: string;
  createdAt: string;
}
