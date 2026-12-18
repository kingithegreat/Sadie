import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-auto-edit-'));
const file = path.join(userData, 'automations.json');
const handlers: Record<string, Function> = {};

jest.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Function) => { handlers[channel] = fn; }, on: jest.fn() },
  BrowserWindow: Object.assign(jest.fn(), { getAllWindows: () => [] }),
  app: { isPackaged: false, getPath: () => userData, getAppPath: () => userData },
  shell: { openExternal: jest.fn(), openPath: jest.fn() },
  dialog: { showMessageBox: jest.fn(), showOpenDialog: jest.fn() },
  nativeTheme: { themeSource: 'system' },
  safeStorage: { isEncryptionAvailable: () => false },
  Notification: jest.fn().mockImplementation(() => ({ show: jest.fn() })),
}));

jest.mock('../n8n-api', () => ({
  createAndActivateWorkflow: jest.fn(),
  deleteWorkflow: jest.fn(),
  ensureWebFetchWorkflow: jest.fn(),
  registerN8nConnectionProvider: jest.fn(),
  verifyN8nConnection: jest.fn(),
}));
jest.mock('../licensing', () => ({
  ...jest.requireActual('../licensing'),
  getCurrentTier: () => 'pro',
}));

import axios from 'axios';
import * as config from '../config-manager';
import * as cloud from '../../shared/cloud-llm';
import { registerIpcHandlers } from '../ipc-handlers';
import { createAutomationHandler, runAutomationHandler, listAutomationsHandler } from '../tools/automation';
import { detectToolCategories } from '../message-router';
import { createAndActivateWorkflow } from '../n8n-api';
import { CREATOR_AUTOMATION_TEMPLATES } from '../../shared/automation-templates';

beforeAll(() => {
  (global as any).__homebot_ipc_registered = false;
  registerIpcHandlers();
});
beforeEach(() => {
  fs.writeFileSync(file, '[]');
  jest.clearAllMocks();
  jest.spyOn(config, 'getSettings').mockReturnValue({ n8nApiKey: 'test-only' } as ReturnType<typeof config.getSettings>);
  jest.spyOn(cloud, 'resolveCloudLLM').mockReturnValue({ active: false } as ReturnType<typeof cloud.resolveCloudLLM>);
  jest.spyOn(axios, 'get').mockResolvedValue({ status: 200 });
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { message: { content: 'Fixture reply' } } });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => fs.rmSync(userData, { recursive: true, force: true }));

test.each(CREATOR_AUTOMATION_TEMPLATES.filter(t => t.id.startsWith('manual-demo-')))('$name can be saved and rerun through the registered runner', async tpl => {
  const result = await createAutomationHandler({name: tpl.name, instructions: tpl.instructions,
    trigger: 'manual', deploy_to_n8n: false, run_now: true}, {} as any);
  expect(result).toMatchObject({success: true, result:{first_run:{status:'success', output:'Fixture reply'}}});
  expect((await runAutomationHandler({automation:tpl.name}, {} as any)).success).toBe(true);
  expect(createAndActivateWorkflow).not.toHaveBeenCalled();
  expect(axios.post).toHaveBeenCalledTimes(2);
  expect(await listAutomationsHandler({}, {} as any)).toMatchObject({result:{count:1,automations:[{last_status:'success',uses_n8n:false}]}});
});

test.each([undefined, {content:''}, {content:'   '}])('No model output means a failed run (%j)', async message => {
  jest.mocked(axios.post).mockResolvedValueOnce({data:{message}});
  const result=await createAutomationHandler({name:'Empty',instructions:'Reply',run_now:true},{} as any);
  expect(result).toMatchObject({success:true,result:{first_run:{status:'error'}}});
  expect(JSON.parse(fs.readFileSync(file,'utf8'))[0].lastStatus).toBe('error');
  expect(createAndActivateWorkflow).not.toHaveBeenCalled();
});

test('UI opt-out persists across a manual run', async () => {
  await handlers['homebot:create-automation'](null,{name:'Simple', instructions:'Reply',trigger:'manual',deployToN8n:false});
  const [stored]=JSON.parse(fs.readFileSync(file,'utf8'));
  expect(stored.allowN8nAutoDeploy).toBe(false);
  expect(await handlers['homebot:run-automation'](null,{id:stored.id})).toMatchObject({success:true});
  expect(createAndActivateWorkflow).not.toHaveBeenCalled();
});

test('An explicit builder request keeps utility tools when sample records mention other categories', () => {
  expect(detectToolCategories('Build a manual automation for radio and music with a draft and open quotes')).toContain('utility');
});
