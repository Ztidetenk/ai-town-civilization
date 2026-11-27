/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    // Pixel art has no round corners and no blur: every radius is square.
    borderRadius: {
      none: '0',
      DEFAULT: '0',
      sm: '0',
      md: '0',
      lg: '0',
      xl: '0',
      full: '0',
    },
    fontFamily: {
      // 8-bit faces: a console-style display font for titles and numbers, and a
      // terminal font that stays readable for longer text. Both only look crisp at the
      // sizes used in the components (body 16-32px, display 10/12/16/24px).
      display: ['"Press Start 2P"', 'monospace'],
      body: ['VT323', 'monospace'],
      note: ['VT323', 'monospace'],
      mono: ['VT323', 'monospace'],
    },
    extend: {
      colors: {
        // Taken from the map: soil and wood around the edges, paper for reading, campfire
        // orange as the one accent, forest green for what's known.
        night: '#1b1410', // soil around the world
        soot: '#241810', // dark window fill
        bark: '#3b2a1c', // raised dark surfaces
        char: '#5a3d26', // lines on dark
        ash: '#c8b08a', // muted text on dark
        bone: '#f7ebcf', // text on dark
        parchment: '#f4e4bc', // paper window fill
        vellum: '#e6cf98', // inset paper
        rule: '#b08850', // lines on paper
        ink: '#2b1a10', // text on paper
        sepia: '#6e4a2a', // secondary text on paper
        ember: { DEFAULT: '#f07a22', soft: '#ffc061', deep: '#a8460c' },
        ochre: '#e0a438',
        rust: '#b8412c',
        moss: { DEFAULT: '#5fa83a', deep: '#3c7a2a' },
        // Kept for upstream components that still use them (e.g. the level editor).
        brown: {
          100: '#FFFFFF',
          200: '#EAD4AA',
          300: '#E4A672',
          500: '#B86F50',
          700: '#743F39',
          800: '#3F2832',
          900: '#181425',
        },
        clay: {
          100: '#C0CBDC',
          300: '#8B9BB4',
          500: '#5A6988',
          700: '#3A4466',
          900: '#181425',
        },
      },
      keyframes: {
        // Movement in whole pixels, a few frames at a time, like a sprite.
        rise: {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'none' },
        },
        flicker: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-1px)' },
        },
        slidein: {
          from: { transform: 'translateY(24px)', opacity: '0' },
          to: { transform: 'none', opacity: '1' },
        },
        blink: {
          '0%, 49%': { opacity: '1' },
          '50%, 100%': { opacity: '0' },
        },
      },
      animation: {
        rise: 'rise 240ms steps(4, end) both',
        flicker: 'flicker 600ms steps(2, end) infinite',
        slidein: 'slidein 320ms steps(4, end) both',
        blink: 'blink 1s steps(1, end) infinite',
      },
    },
  },
  plugins: [require('@tailwindcss/forms')],
};
