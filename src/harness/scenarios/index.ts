/** The scenario registry. `?scenario=<id>`; unknown ids fall back to `dashboard`. */

import type { Scenario } from '../types';
import { agentsScenarios } from './agents';
import { agentsDesktopScenarios } from './agentsDesktop';
import { agentsBriefScenarios } from './agentsBrief';
import { agentsDeskStatusScenarios } from './agentsDeskStatus';
import { agentsWelcomeBackScenarios } from './agentsWelcomeBack';
import { agentsProjectScenarios } from './agentsProject';
import { agentsWorkScenarios } from './agentsWork';
import { agentsWalmartScenarios } from './agentsWalmart';
import { agentsLimitsScenarios } from './agentsLimits';
import { agentsDeskScenarios } from './agentsDesk';
import { agentsLiveScenarios } from './agentsLive';
import { agentsResultsScenarios } from './agentsResults';
import { agentsShowWorkScenarios } from './agentsShowWork';
import { agentsBlocksScenarios } from './agentsBlocks';
import { agentsWideTablesScenarios } from './agentsWideTables';
import { agentsPageScenarios } from './agentsPage';
import { agentsDraftScenarios } from './agentsDrafts';
import { agentsMessageMenuScenarios } from './agentsMessageMenu';
import { agentsPathsScenarios } from './agentsPaths';
import { agentsWorkingScenarios } from './agentsWorking';
import { agentsApprovalScenarios } from './agentsApprovals';
import {
  agentsBubbleScenarios,
  agentsChatWidthScenarios,
  agentsComposerSuggestionScenario,
  agentsWideScenario,
} from './agentsBubbles';
import { agentsNewAgentScenarios } from './agentsNewAgent';
import { agentsReplyScenarios } from './agentsReply';
import { agentsDoneCheckScenarios } from './agentsDoneCheck';
import { agentsTasksScenarios } from './agentsTasks';
import { keyboardHelpScenarios } from './keyboardHelp';
import { agentsQaScenarios } from './agentsQa';
import { agentsCatchUpScenarios } from './agentsCatchUp';
import { agentsBriefBlocksScenarios } from './agentsBriefBlocks';
import { agentsDeadlineCardScenarios } from './agentsDeadlineCard';
import { agentsPreviewScenarios } from './agentsPreview';
import { agentsRoomsScenarios } from './agentsRooms';
import { agentsTakeoverScenarios } from './agentsTakeover';
import { agentsStackScenarios } from './agentsStack';
import { agentsFirstWinScenarios } from './agentsFirstWin';
import { agentsGuideScenarios } from './agentsGuide';
import { agentsNestedListScenarios } from './agentsNestedList';
import { agentsStartersScenarios } from './agentsStarters';
import { agentsStressScenarios } from './agentsStress';
import { agentsTortureScenarios } from './agentsTorture';
import { agentsLongChatScenarios } from './agentsLongChat';
import { agentsVideoScenarios } from './agentsVideo';
import { agentsInlineComposerScenarios } from './agentsInlineComposer';
import { agentsRequestsScenarios } from './agentsRequests';
import { agentsChiefCopiesScenarios } from './agentsChiefCopies';
import { agentsChiefFlowScenarios } from './agentsChiefFlow';
import { agentsChiefVoiceScenarios } from './agentsChiefVoice';
import { agentsUsageScenarios } from './agentsUsage';
import { agentsUsageViewScenarios } from './agentsUsageView';
import { agentsLoginsScenarios } from './agentsLogins';
import { agentsMacAppsScenarios } from './agentsMacApps';
import { agentsPolicyScenarios } from './agentsPolicy';
import { agentsRecipeScenarios } from './agentsRecipe';
import { agentsSkillsScenarios } from './agentsSkills';
import { settingsWindowScenarios } from './settingsWindow';
import { accountScenarios } from './account';
import { agentsStepsScenarios } from './agentsSteps';
import { agentsProbeScenarios } from './agentsProbe';
import { agentsFailureScenarios } from './agentsFailures';
import { agentsStepInScenarios } from './agentsStepIn';
import { agentsHeavyScenarios } from './agentsHeavy';
import { agentsCrossoverScenarios } from './agentsCrossover';
import { agentsTeamSetupScenarios } from './agentsTeamSetup';
import { agentsTrafficScenarios } from './agentsTraffic';
import { agentsHeaderScenarios } from './agentsHeader';
import { agentsAccountsScenarios } from './agentsAccounts';
import { agentsSidebarFootScenarios } from './agentsSidebarFoot';
import { agentsSidebarStatesScenarios } from './agentsSidebarStates';
import { agentsSidebarGateScenarios } from './agentsSidebarGate';
import { agentsKeysScenarios } from './agentsKeys';
import { agentsInFlightScenarios } from './agentsInFlight';
import { missionScenarios, missionSetupScenarios } from './missions';
import { appScenarios } from './app';
import { onboardingFlowScenarios } from './onboardingFlow';
import { featureScenarios } from './features';
import { hostingScenarios } from './hosting';
import { hostingConnectScenarios } from './hostingConnect';
import { issueReportScenarios } from './issueReports';
import { layoutScenarios } from './layout';
import { migrationScenarios } from './migration';
import { phoneScenarios } from './phone';
import { phoneInstallScenarios } from './phoneInstall';
import { previewErrorScenarios } from './previewError';
import { remoteScenarios } from './remote';
import { teamScenarios } from './team';
import { projectsAtWorkScenarios } from './projectsAtWork';
import { projectsDashboardScenarios } from './projectsDashboard';
import { connectiveScenarios } from './connective';

export const scenarios: Scenario[] = [
  ...agentsScenarios,
  ...connectiveScenarios,
  ...agentsKeysScenarios,
  ...agentsInFlightScenarios,
  ...missionScenarios,
  ...missionSetupScenarios,
  ...agentsDesktopScenarios,
  ...agentsBriefScenarios,
  ...agentsDeskStatusScenarios,
  ...agentsWelcomeBackScenarios,
  ...agentsProjectScenarios,
  ...agentsWorkScenarios,
  ...agentsWalmartScenarios,
  ...agentsLimitsScenarios,
  ...agentsDeskScenarios,
  ...agentsLiveScenarios,
  ...agentsResultsScenarios,
  ...agentsShowWorkScenarios,
  ...agentsBlocksScenarios,
  ...agentsWideTablesScenarios,
  ...agentsPageScenarios,
  ...agentsDraftScenarios,
  ...agentsMessageMenuScenarios,
  ...agentsPathsScenarios,
  ...agentsWorkingScenarios,
  ...agentsApprovalScenarios,
  ...agentsBubbleScenarios,
  agentsWideScenario,
  ...agentsChatWidthScenarios,
  agentsComposerSuggestionScenario,
  ...agentsNewAgentScenarios,
  ...agentsReplyScenarios,
  ...agentsDoneCheckScenarios,
  ...agentsTasksScenarios,
  ...keyboardHelpScenarios,
  ...agentsQaScenarios,
  ...agentsCatchUpScenarios,
  ...agentsBriefBlocksScenarios,
  ...agentsDeadlineCardScenarios,
  ...agentsPreviewScenarios,
  ...agentsRoomsScenarios,
  ...agentsTakeoverScenarios,
  ...agentsStackScenarios,
  ...agentsFirstWinScenarios,
  ...agentsGuideScenarios,
  ...agentsNestedListScenarios,
  ...agentsStartersScenarios,
  ...agentsStressScenarios,
  ...agentsTortureScenarios,
  ...agentsLongChatScenarios,
  ...agentsVideoScenarios,
  ...agentsInlineComposerScenarios,
  ...agentsRequestsScenarios,
  ...agentsChiefCopiesScenarios,
  ...agentsChiefFlowScenarios,
  ...agentsChiefVoiceScenarios,
  ...agentsUsageScenarios,
  ...agentsUsageViewScenarios,
  ...agentsLoginsScenarios,
  ...agentsMacAppsScenarios,
  ...agentsPolicyScenarios,
  ...agentsRecipeScenarios,
  ...agentsSkillsScenarios,
  ...settingsWindowScenarios,
  ...accountScenarios,
  ...agentsStepsScenarios,
  ...agentsProbeScenarios,
  ...agentsFailureScenarios,
  ...agentsStepInScenarios,
  ...agentsHeavyScenarios,
  ...agentsCrossoverScenarios,
  ...agentsTeamSetupScenarios,
  ...agentsTrafficScenarios,
  ...agentsHeaderScenarios,
  ...agentsAccountsScenarios,
  ...agentsSidebarFootScenarios,
  ...agentsSidebarStatesScenarios,
  ...agentsSidebarGateScenarios,
  ...appScenarios,
  ...projectsDashboardScenarios,
  ...onboardingFlowScenarios,
  ...featureScenarios,
  ...hostingScenarios,
  ...hostingConnectScenarios,
  ...issueReportScenarios,
  ...layoutScenarios,
  ...migrationScenarios,
  ...phoneScenarios,
  ...phoneInstallScenarios,
  ...previewErrorScenarios,
  ...remoteScenarios,
  ...teamScenarios,
  ...projectsAtWorkScenarios,
];

export const DEFAULT_SCENARIO = 'dashboard';

export function findScenario(id: string | null): Scenario {
  return (
    scenarios.find((s) => s.id === id) ??
    scenarios.find((s) => s.id === DEFAULT_SCENARIO) ??
    scenarios[0]
  );
}
