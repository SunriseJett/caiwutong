/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{vue,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#1E3A5F',
          hover: '#162C49',
          light: '#EBF1F7',
        },
        surface: {
          page: '#F4F6F9',
          card: '#FFFFFF',
          border: '#DCE2EA',
        },
      },
    },
  },
  plugins: [],
};
