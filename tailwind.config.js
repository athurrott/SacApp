/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    './index.html',
    './src/**/*.{js,ts,html}'
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        serif: ['Lora', 'Georgia', 'serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace']
      },
      colors: {
        boardBg: '#161512',
        panelBg: '#262421',
        panelHover: '#302e2a',
        borderSubtle: '#383530',
        accentBlue: '#3692e7',
        accentGreen: '#81b64c'
      }
    }
  },
  plugins: []
};
