import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (error.response?.status === 401) {
      const reqUrl = String(error.config?.url || '');
      const onLiveStudio = window.location.pathname.startsWith('/live-studio');
      if (!reqUrl.includes('/live/exchange-ticket')) {
        localStorage.removeItem('token');
      }
      if (!onLiveStudio) {
        window.location.href = '/login';
      }
      return Promise.reject(error);
    }

    const config = error.config as (typeof error.config & { _retried?: boolean }) | undefined;
    if (
      config &&
      !error.response &&
      !config._retried &&
      String(config.method || '').toLowerCase() === 'get'
    ) {
      config._retried = true;
      await new Promise((resolve) => setTimeout(resolve, 250));
      return api.request(config);
    }

    return Promise.reject(error);
  }
);

export default api;
