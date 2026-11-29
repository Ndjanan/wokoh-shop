/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // « brand » = couleur du client (orange par défaut ; à changer ici). Les boutons utilisent 700 (#c2410c) : texte blanc dessus = contraste 5,2:1 (lisible en plein soleil).
        brand: { 50: "#fff7ed", 100: "#ffedd5", 200: "#fed7aa", 500: "#f97316", 600: "#ea580c", 700: "#c2410c", 800: "#9a3412" }
      },
      fontFamily: { sans: ["system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"] }
    }
  },
  plugins: []
};
