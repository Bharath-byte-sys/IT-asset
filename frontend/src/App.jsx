import { AuthProvider } from "./modules/auth/AuthContext.jsx";
import { AppRoutes } from "./routes/AppRoutes.jsx";
import { InternalThemeProvider } from "./modules/theme/InternalTheme.jsx";
import './styles/license-demo.css';

export default function App() {
    return <InternalThemeProvider><AuthProvider>
        {import.meta.env.VITE_APP_DEMO === 'true' && <div className="license-demo-banner" role="status">Demo data</div>}
        <AppRoutes />
    </AuthProvider></InternalThemeProvider>;
}
