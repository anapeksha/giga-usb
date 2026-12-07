import { QueryClient, QueryClientProvider } from '@tanstack/solid-query';
import { render } from '@solidjs/web';
import App from './App';
import './styles.css';

const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 1000 },
    mutations: { retry: false },
  },
});

render(
  () => (
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>
  ),
  document.getElementById('root')!,
);
