// The page of each module. A module adds its page here once it works; an address without one gets "Page not found".
import type { ComponentType } from 'react';
import { AgentDesignPage } from '../../../modules/agents/design.tsx';
import { AiDesignPage } from '../../../modules/ai-infrastructure/design.tsx';
import { DataDesignPage } from '../../../modules/data/design.tsx';
import { EngineeringDesignPage } from '../../../modules/engineering/design.tsx';
import { ExecutiveDesignPage } from '../../../modules/executive/design.tsx';
import { GovernanceDesignPage } from '../../../modules/governance/design.tsx';
import { KnowledgePage } from '../../../modules/knowledge/page.tsx';
import type { Action, ModuleName, SessionT } from '../../../packages/contracts/index.ts';
/** `can` says which buttons to show; the server still decides. Call `refresh` after changing something the shell shows, such as the stop switch. */
export type ModulePageProps = { can: (a: Action) => boolean; session: SessionT; refresh: () => void };
export const MODULE_PAGES: Partial<Record<ModuleName, ComponentType<ModulePageProps>>> = { agents: AgentDesignPage, 'ai-infrastructure': AiDesignPage, data: DataDesignPage, engineering: EngineeringDesignPage, executive: ExecutiveDesignPage, governance: GovernanceDesignPage, knowledge: KnowledgePage };
