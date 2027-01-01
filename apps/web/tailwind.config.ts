import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)', 'Plus Jakarta Sans', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        rail: {
          bg: 'var(--rail-bg)',
          active: 'var(--rail-active)',
          hover: 'var(--rail-hover)',
          text: 'var(--rail-text)',
        },
        brand: {
          primary: 'var(--brand-primary)',
          hover: 'var(--brand-primary-hover)',
          teal: 'var(--brand-secondary-teal)',
          gold: 'var(--brand-gold-ring)',
        },
        surface: {
          page: 'var(--surface-page)',
          card: 'var(--surface-card)',
          subtle: 'var(--surface-subtle)',
          mint: 'var(--surface-mint-active)',
        },
        hairline: 'var(--border-hairline)',
        ink: {
          primary: 'var(--ink-primary)',
          secondary: 'var(--ink-secondary)',
          muted: 'var(--ink-muted)',
        },
      },
    },
  },
  plugins: [],
};

export default config;
