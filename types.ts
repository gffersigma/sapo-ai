
export interface UserData {
  name: string;
}

export interface AppState {
  isFurtiveMode: boolean;
  isConnected: boolean;
  isStreaming: boolean;
  userName: string;
}

export enum VoiceName {
  FENRIR = 'Fenrir',
  PUCK = 'Puck',
  CHARON = 'Charon',
  KORE = 'Kore',
  ZEPHYR = 'Zephyr'
}
