import { ThemeProvider } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { ThemeContextProvider, useThemeContext } from './contexts/ThemeContext';
import { NotificationProvider } from './contexts/NotificationContext';
import { ProtectedRoute } from './components/common/ProtectedRoute';
import { ShellLayout } from './components/shell';
import { TimeZoneSync } from './components/shell/TimeZoneSync';
import { ConfirmProvider } from './ui';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { RequireSettingsCard } from './components/settings/RequireSettingsCard';
import { ADMIN_HUB_PATH, ADMIN_SECTIONS } from './config/adminSections';

// Not lazy: it takes the access token out of the address, so it must run before
// any request goes out (its own chunk included) and even if a chunk fails to load.
import AuthCallbackPage from './pages/AuthCallbackPage';

// Pages (lazy loaded)
import { Suspense, lazy } from 'react';
import { LoadingSpinner } from './components/common/LoadingSpinner';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ChangePasswordPage = lazy(() => import('./pages/ChangePasswordPage'));
const ActivateDevicePage = lazy(() => import('./pages/ActivateDevicePage'));
const OAuthConsentPage = lazy(() => import('./pages/oauth/OAuthConsentPage'));
const OAuthErrorPage = lazy(() => import('./pages/oauth/OAuthErrorPage'));
const HomePage = lazy(() => import('./pages/HomePage'));
const UserSettingsHubPage = lazy(() => import('./pages/settings/UserSettingsHubPage'));
const ProfileSettingsPage = lazy(() => import('./pages/settings/ProfileSettingsPage'));
const AppearanceSettingsPage = lazy(() => import('./pages/settings/AppearanceSettingsPage'));
const AiModelSettingsPage = lazy(() => import('./pages/settings/AiModelSettingsPage'));
const AiUsageSettingsPage = lazy(() => import('./pages/settings/AiUsageSettingsPage'));
const ConnectedAppsPage = lazy(() => import('./pages/settings/ConnectedAppsPage'));
const AccessTokensPage = lazy(() => import('./pages/settings/AccessTokensPage'));
const SignInSecurityPage = lazy(() => import('./pages/settings/SignInSecurityPage'));
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage'));
const NewConnectionPage = lazy(() => import('./pages/NewConnectionPage'));
const SemanticModelsPage = lazy(() => import('./pages/SemanticModelsPage'));
const NewSemanticModelPage = lazy(() => import('./pages/NewSemanticModelPage'));
const SemanticModelDetailPage = lazy(() => import('./pages/SemanticModelDetailPage'));
const SemanticModelVersionPage = lazy(() => import('./pages/SemanticModelHistoryPages').then((m) => ({ default: m.SemanticModelVersionPage })));
const SemanticModelComparePage = lazy(() => import('./pages/SemanticModelHistoryPages').then((m) => ({ default: m.SemanticModelComparePage })));
const SemanticModelElementHistoryPage = lazy(() => import('./pages/SemanticModelHistoryPages').then((m) => ({ default: m.SemanticModelElementHistoryPage })));
const SemanticModelElementHistoryRedirect = lazy(() => import('./pages/SemanticModelHistoryPages').then((m) => ({ default: m.SemanticModelElementHistoryRedirect })));
const SemanticModelRunPage = lazy(() => import('./pages/SemanticModelRunPage'));
const OntologiesPage = lazy(() => import('./pages/OntologiesPage'));
const OntologyDetailPage = lazy(() => import('./pages/OntologyDetailPage'));
const ConnectDataPage = lazy(() => import('./pages/ConnectDataPage'));
const OntologyVersionPage = lazy(() => import('./pages/OntologyHistoryPages').then((m) => ({ default: m.OntologyVersionPage })));
const OntologyComparePage = lazy(() => import('./pages/OntologyHistoryPages').then((m) => ({ default: m.OntologyComparePage })));
const OntologyElementHistoryPage = lazy(() => import('./pages/OntologyHistoryPages').then((m) => ({ default: m.OntologyElementHistoryPage })));
const ConceptHistoryRedirect = lazy(() => import('./pages/OntologyHistoryPages').then((m) => ({ default: m.ConceptHistoryRedirect })));
const DataAgentPage = lazy(() => import('./pages/DataAgentPage'));
const AdminSettingsHubPage = lazy(() => import('./pages/admin/AdminSettingsHubPage'));
const UsersPage = lazy(() => import('./pages/admin/UsersPage'));
const GroupsPage = lazy(() => import('./pages/admin/GroupsPage'));
const AccessReviewPage = lazy(() => import('./pages/admin/AccessReviewPage'));
const AllowlistPage = lazy(() => import('./pages/admin/AllowlistPage'));
const AuthenticationPage = lazy(() => import('./pages/admin/AuthenticationPage'));
const LlmProvidersPage = lazy(() => import('./pages/admin/LlmProvidersPage'));
const AgentConfigPage = lazy(() => import('./pages/admin/AgentConfigPage'));
const AiClientsPage = lazy(() => import('./pages/admin/AiClientsPage'));
const InterfaceSettingsPage = lazy(() => import('./pages/admin/InterfaceSettingsPage'));
const ApiReferenceSettingsPage = lazy(() => import('./pages/admin/ApiReferenceSettingsPage'));
const ValueIndexSettingsPage = lazy(() => import('./pages/admin/ValueIndexSettingsPage'));
const DeepResearchSettingsPage = lazy(() => import('./pages/admin/DeepResearchSettingsPage'));
const WebSearchSettingsPage = lazy(() => import('./pages/admin/WebSearchSettingsPage'));
const OntologyDoctorSettingsPage = lazy(() => import('./pages/admin/OntologyDoctorSettingsPage'));
const SemanticModelSettingsPage = lazy(() => import('./pages/admin/SemanticModelSettingsPage'));
const BenchmarksPage = lazy(() => import('./pages/admin/BenchmarksPage'));
const BenchmarkSuitePage = lazy(() => import('./pages/admin/BenchmarkSuitePage'));
const BenchmarkDetailPage = lazy(() => import('./pages/admin/BenchmarkDetailPage'));
const NewBenchmarkPage = lazy(() => import('./pages/admin/NewBenchmarkPage'));
const BenchmarkComparePage = lazy(() => import('./pages/admin/BenchmarkComparePage'));
const BenchmarkTrialPage = lazy(() => import('./pages/admin/BenchmarkTrialPage'));
const AnswerPage = lazy(() => import('./pages/admin/AnswerPage'));
const OntologyAnswerPage = lazy(() => import('./pages/OntologyAnswerPage'));
const AnswersPage = lazy(() => import('./pages/admin/AnswersPage'));
const AiUsagePage = lazy(() => import('./pages/admin/AiUsagePage'));
const AiUsagePersonPage = lazy(() => import('./pages/admin/AiUsagePersonPage'));
const TokenBudgetsPage = lazy(() => import('./pages/admin/TokenBudgetsPage'));
const ChangeHistoryPage = lazy(() => import('./pages/admin/ChangeHistoryPage'));
const AboutPage = lazy(() => import('./pages/admin/AboutPage'));
const SampleDataPage = lazy(() => import('./pages/admin/SampleDataPage'));
const SharedChatPage = lazy(() => import('./pages/SharedChatPage'));
const DataImportsPage = lazy(() => import('./pages/DataImportsPage'));
const NewDataImportPage = lazy(() => import('./pages/NewDataImportPage'));
const DataImportDetailPage = lazy(() => import('./pages/DataImportDetailPage'));
const OntologyPackagePage = lazy(() => import('./pages/OntologyPackagePage'));

// Test login page (development only)
const TestLoginPage = import.meta.env.PROD
  ? null
  : lazy(() => import('./pages/TestLoginPage'));

/** An old address whose filters live in the query string: `<Navigate to="…">` alone drops them. */
function RedirectKeepingQuery({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: to, search, hash }} replace />;
}

function AppRoutes() {
  const { theme } = useThemeContext();

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <ErrorBoundary>
        <Suspense fallback={<LoadingSpinner fullScreen />}>
          <Routes>
            {/* Public routes */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />
            {/* Email and password sign-in (epic #381); redirects to /login when it is off */}
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/share/:shareToken" element={<SharedChatPage />} />
            {/* Where the OAuth authorize endpoint sends a request it cannot return to the app */}
            <Route path="/oauth/error" element={<OAuthErrorPage />} />

            {/* Test login (development only) */}
            {!import.meta.env.PROD && TestLoginPage && (
              <Route path="/testing/login" element={<TestLoginPage />} />
            )}

            {/* Protected routes */}
            <Route
              element={
                <ConfirmProvider>
                  <ProtectedRoute />
                </ConfirmProvider>
              }
            >
              {/* Device activation page - without layout for full-screen experience */}
              <Route path="/activate" element={<ActivateDevicePage />} />
              {/* A temporary password: ProtectedRoute sends every page here until it is changed */}
              <Route path="/change-password" element={<ChangePasswordPage />} />
              {/* An AI app asks to use the account (MCP): full-screen card, outside the shell */}
              <Route path="/oauth/consent" element={<OAuthConsentPage />} />

              <Route element={<ShellLayout />}>
                <Route path="/" element={<HomePage />} />
                <Route path="/settings" element={<UserSettingsHubPage />} />
                <Route path="/settings/profile" element={<ProfileSettingsPage />} />
                <Route path="/settings/appearance" element={<AppearanceSettingsPage />} />
                <Route path="/settings/security" element={<SignInSecurityPage />} />
                <Route path="/settings/ai-model" element={<AiModelSettingsPage />} />
                <Route path="/settings/ai-usage" element={<AiUsageSettingsPage />} />
                <Route path="/settings/connected-apps" element={<ConnectedAppsPage />} />
                <Route path="/settings/tokens" element={<AccessTokensPage />} />
                <Route path="/connections" element={<ConnectionsPage />} />
                <Route path="/connections/new" element={<NewConnectionPage />} />
                <Route path="/semantic-models" element={<SemanticModelsPage />} />
                <Route path="/semantic-models/new" element={<NewSemanticModelPage />} />
                <Route path="/semantic-models/runs/:runId" element={<SemanticModelRunPage />} />
                <Route path="/semantic-models/:id" element={<SemanticModelDetailPage />} />
                <Route path="/semantic-models/:id/history/compare" element={<SemanticModelComparePage />} />
                <Route path="/semantic-models/:id/history/elements/:lineageId" element={<SemanticModelElementHistoryPage />} />
                <Route path="/semantic-models/:id/history/:version" element={<SemanticModelVersionPage />} />
                <Route path="/semantic-models/:id/elements/:elementId/history" element={<SemanticModelElementHistoryRedirect />} />
                <Route path="/semantic-models/:id/:tab" element={<SemanticModelDetailPage />} />
                <Route path="/ontologies" element={<OntologiesPage />} />
                <Route path="/ontologies/import/:packageId" element={<OntologyPackagePage />} />
                <Route path="/ontologies/:id" element={<OntologyDetailPage />} />
                <Route path="/ontologies/:id/connect" element={<ConnectDataPage />} />
                <Route path="/ontologies/:id/history/compare" element={<OntologyComparePage />} />
                <Route path="/ontologies/:id/history/elements/:lineageId" element={<OntologyElementHistoryPage />} />
                <Route path="/ontologies/:id/history/:version" element={<OntologyVersionPage />} />
                <Route path="/ontologies/:id/concepts/:name/history" element={<ConceptHistoryRedirect />} />
                <Route path="/ontologies/:id/answers/:messageId" element={<OntologyAnswerPage />} />
                <Route path="/agent" element={<DataAgentPage />} />
                <Route path="/agent/:chatId" element={<DataAgentPage />} />
                <Route path="/data-imports" element={<DataImportsPage />} />
                <Route path="/data-imports/new" element={<NewDataImportPage />} />
                <Route path="/data-imports/:id" element={<DataImportDetailPage />} />

                {/* Administration: every page is guarded by its card in ADMIN_SECTIONS */}
                <Route element={<RequireSettingsCard sections={ADMIN_SECTIONS} hubPath={ADMIN_HUB_PATH} />}>
                  <Route path="/admin/settings" element={<AdminSettingsHubPage />} />
                  <Route path="/admin/settings/users" element={<UsersPage />} />
                  <Route path="/admin/settings/groups" element={<GroupsPage />} />
                  <Route path="/admin/settings/access-review" element={<AccessReviewPage />} />
                  <Route path="/admin/settings/allowlist" element={<AllowlistPage />} />
                  <Route path="/admin/settings/authentication" element={<AuthenticationPage />} />
                  <Route path="/admin/settings/llm-providers" element={<LlmProvidersPage />} />
                  <Route path="/admin/settings/agents" element={<AgentConfigPage />} />
                  <Route path="/admin/settings/ai-clients" element={<AiClientsPage />} />
                  <Route path="/admin/settings/benchmarks" element={<BenchmarksPage />} />
                  <Route path="/admin/settings/benchmarks/suites/:key" element={<BenchmarkSuitePage />} />
                  <Route path="/admin/settings/benchmarks/new" element={<NewBenchmarkPage />} />
                  {/* Benchmark detail (#253). React Router ranks static segments first, so `/new` and `/suites/…` are never taken as an :id. */}
                  <Route path="/admin/settings/benchmarks/:id" element={<BenchmarkDetailPage />} />
                  {/* Trial drill-down and compare with a baseline (#254). */}
                  <Route path="/admin/settings/benchmarks/:id/trials/:trialId" element={<BenchmarkTrialPage />} />
                  <Route path="/admin/settings/benchmarks/:id/compare/:baseline" element={<BenchmarkComparePage />} />
                  <Route path="/admin/settings/interface" element={<InterfaceSettingsPage />} />
                  <Route path="/admin/settings/value-index" element={<ValueIndexSettingsPage />} />
                  <Route path="/admin/settings/deep-research" element={<DeepResearchSettingsPage />} />
                  <Route path="/admin/settings/web-search" element={<WebSearchSettingsPage />} />
                  <Route path="/admin/settings/semantic-models" element={<SemanticModelSettingsPage />} />
                  <Route path="/admin/settings/ontology-doctor" element={<OntologyDoctorSettingsPage />} />
                  <Route path="/admin/settings/answers" element={<AnswersPage />} />
                  <Route path="/admin/settings/answers/:ontologyId/:messageId" element={<AnswerPage />} />
                  <Route path="/admin/settings/ai-usage" element={<AiUsagePage />} />
                  <Route path="/admin/settings/ai-usage/users/:userId" element={<AiUsagePersonPage />} />
                  <Route path="/admin/settings/token-budgets" element={<TokenBudgetsPage />} />
                  <Route path="/admin/settings/api-reference" element={<ApiReferenceSettingsPage />} />
                  <Route path="/admin/settings/sample-data" element={<SampleDataPage />} />
                  <Route path="/admin/settings/change-history" element={<ChangeHistoryPage />} />
                  <Route path="/admin/settings/about" element={<AboutPage />} />
                </Route>
                {/* Old addresses */}
                <Route path="/settings/ai-provider" element={<Navigate to="/settings/ai-model" replace />} />
                <Route path="/admin" element={<Navigate to={ADMIN_HUB_PATH} replace />} />
                <Route path="/admin/users" element={<Navigate to="/admin/settings/users" replace />} />
                <Route path="/admin/settings/diagnostics" element={<RedirectKeepingQuery to="/admin/settings/answers" />} />
                <Route path="/admin/settings/feature-flags" element={<Navigate to="/admin/settings/web-search" replace />} />
                <Route path="/admin/settings/advanced" element={<Navigate to={ADMIN_HUB_PATH} replace />} />
              </Route>
            </Route>

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </ThemeProvider>
  );
}

export default function App() {
  return (
    <ThemeContextProvider>
      <AuthProvider>
        <TimeZoneSync />
        <NotificationProvider>
          <AppRoutes />
        </NotificationProvider>
      </AuthProvider>
    </ThemeContextProvider>
  );
}
