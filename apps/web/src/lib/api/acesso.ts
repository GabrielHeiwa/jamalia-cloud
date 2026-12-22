import { request } from "./http";
import type { User } from "./tipos";

// Login e conta do dono: já ligados à API real (E1-05).

export const acesso = {
  async setupNeeded(): Promise<boolean> {
    return (await request<{ needed: boolean }>("/auth/setup")).needed;
  },
  async setup(body: { setupToken: string; username: string; password: string }): Promise<User> {
    return (await request<{ user: User }>("/auth/setup", { method: "POST", body })).user;
  },
  async login(username: string, password: string): Promise<User> {
    return (await request<{ user: User }>("/auth/login", { method: "POST", body: { username, password } }))
      .user;
  },
  async me(): Promise<User> {
    return (await request<{ user: User }>("/auth/me")).user;
  },
  async logout(): Promise<void> {
    await request<void>("/auth/logout", { method: "POST" });
  },
};
