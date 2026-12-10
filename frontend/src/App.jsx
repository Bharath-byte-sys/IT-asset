import { AuthProvider } from "./modules/auth/AuthContext.jsx";
import { AppRoutes } from "./routes/AppRoutes.jsx";
import { InternalThemeProvider } from "./modules/theme/InternalTheme.jsx";
import './styles/license-demo.css';

export default function App() {
    return <InternalThemeProvider><AuthProvider>
        <AppRoutes />
    </AuthProvider></InternalThemeProvider>;
}
