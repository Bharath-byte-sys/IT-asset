import { useAuth } from "./AuthContext.jsx";

export function DevelopmentPreviewNotice() {
    const { session } = useAuth();
    if (!session?.developmentPreview)
        return null;
    return <p className="dashboard-preview-notice" role="status"><strong>Development Preview</strong> · Read-only access.</p>;
}
