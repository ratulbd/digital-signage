import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { User } from '../types';
import api from '../services/api';

interface AuthContextValue {
  user: User | null;
  token: string | null;
  login: (email: string, password: string) => Promise<void>;
  setAuthSession: (newToken: string, newUser: User) => void;
  logout: () => void;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function decodeJwt(token: string): User | null {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')
    );
    const payload = JSON.parse(jsonPayload);
    return payload.user ?? payload ?? null;
  } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const isTicketExchange =
      window.location.pathname.startsWith('/live-studio') &&
      new URLSearchParams(window.location.search).has('ticket');
    if (isTicketExchange) {
      setIsLoading(false);
      return;
    }

    const storedToken = localStorage.getItem('token');
    if (storedToken) {
      const decodedUser = decodeJwt(storedToken);
      if (decodedUser) {
        setToken(storedToken);
        setUser(decodedUser);
        api.get('/auth/me')
          .then((res) => setUser(res.data.user))
          .catch(() => { localStorage.removeItem('token'); setToken(null); setUser(null); });
      } else {
        localStorage.removeItem('token');
      }
    }
    setIsLoading(false);
  }, []);

  const setAuthSession = (newToken: string, newUser: User) => {
    localStorage.setItem('token', newToken);
    setToken(newToken);
    setUser(newUser);
  };

  const login = async (email: string, password: string) => {
    const res = await api.post('/auth/login', { email, password });
    const { token: newToken, user: newUser } = res.data as { token: string; user: User };
    setAuthSession(newToken, newUser);
  };

  const logout = () => {
    localStorage.removeItem('token');
    setToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, token, login, setAuthSession, logout, isLoading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
