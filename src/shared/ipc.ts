/**
 * IPC 契约总入口：保持 '@shared/ipc' 导入路径不变，具体定义按领域拆在同目录 ipc*.ts。
 * 新增通道/接口时优先落到对应领域文件，这里只做统一转出。
 */
export { IPC_CHANNELS } from './ipcChannels'
export type { FileSnapshotEntry } from './fileSnapshots'
export type {
  AppGeneralSettings,
  AppThemeMode,
  DiagnosticEntry,
  EyedropperShortcutState,
  LocalLibraryEntry,
  LocalLibrarySnapshot,
  LogsExportResult,
  PriceLibraryImportResult,
  PriceLibraryItemsResult,
  PriceLibraryMetaInput,
  PriceLibrarySaveResult,
  PriceLibraryStats,
  ProjectMeta,
  ProjectSummary,
  RecentFileEntry,
  SkillInfo,
  SkillSyncStateInfo,
  StorageClearResult,
  StorageEntryInfo,
  StorageEntryKind,
  StorageSummary,
  WorkspaceEntry
} from './ipcApp'
export type {
  CcSwitchCandidate,
  DirectImagePayload,
  DirectImageProgressEvent,
  DirectImageResult,
  EyedropperCapturePayload,
  ForceCompactResult,
  ModelSettingsState,
  PersistedTurnItem,
  SendMessagePayload,
  SideAskPayload,
  SideAskResult,
  TaskSummary,
  ToolCallRecord
} from './ipcAgent'
export type {
  DocumentIndexSummary,
  DocumentIndexSummaryEntry,
  RegulationDocumentListResult,
  RegulationDocumentRow,
  RegulationSemanticBuildResult,
  RegulationSemanticStatus,
  RegulationStatsResult
} from './ipcRegulation'
export type {
  CalibrationBuildPayload,
  CalibrationBuildResult,
  CalibrationBuildingReport,
  CalibrationCheck,
  CalibrationConflictItem,
  CalibrationDecisionPayload,
  CalibrationEvidenceComponent,
  CalibrationEvidenceConflict,
  CalibrationEvidenceReport,
  CalibrationEvidenceSource,
  CalibrationEvidenceValue,
  CalibrationExportDxfResult,
  CalibrationExportGlbResult,
  CalibrationFloorSummary,
  CalibrationFrameInfo,
  CalibrationInspectResult,
  CalibrationLayerPreviewResult,
  CalibrationLayerTemplate,
  CalibrationLayerVectorsResult,
  CalibrationProgressEvent
} from './ipcCalibration'
export type {
  CadArcEntity,
  CadCircleEntity,
  CadEntity,
  CadFrame,
  CadLayerInfo,
  CadPolylineEntity,
  CadPreviewResult,
  CadSnapPoint,
  CadTextEntity,
  ModelPreviewResult
} from './ipcCad'
export type { McpConnectorInfo, McpUpdateEntry, McpUpdateCheckResult } from './ipcMcp'
export type {
  RegulationLoadWarning,
  RegulationLoadWarningReason
} from './regulationLoadDiagnostics'
export type { DesignAgentBridgeApi } from './ipcBridge'
