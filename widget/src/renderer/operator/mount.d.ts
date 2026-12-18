import type { SavedAutomation } from '../../shared/types';
export declare function mountDesk(host: HTMLElement, runs?: SavedAutomation[], chat?: (prompt:string)=>void): () => void;
