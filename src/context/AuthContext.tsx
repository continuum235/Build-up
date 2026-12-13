import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import * as SecureStore from "expo-secure-store";

const TOKEN_KEY = "buildup.auth.token";
const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";

type AuthContextValue = {
  isLoaded: boolean;
  isSignedIn: boolean;
  getToken: () => Promise<string | null>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

async function request(path: string, body: Record<string, string>) {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message ?? "Authentication failed");
  }
  return data as { token: string };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    SecureStore.getItemAsync(TOKEN_KEY)
      .then(setToken)
      .finally(() => setIsLoaded(true));
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    isLoaded,
    isSignedIn: Boolean(token),
    getToken: async () => token,
    signIn: async (email, password) => {
      const result = await request("/auth/login", { email, password });
      await SecureStore.setItemAsync(TOKEN_KEY, result.token);
      setToken(result.token);
    },
    signUp: async (name, email, password) => {
      const result = await request("/auth/register", { name, email, password });
      await SecureStore.setItemAsync(TOKEN_KEY, result.token);
      setToken(result.token);
    },
    signOut: async () => {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      setToken(null);
    },
  }), [isLoaded, token]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
