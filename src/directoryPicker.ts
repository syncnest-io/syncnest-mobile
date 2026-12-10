import { Platform } from 'react-native'
import * as FileSystem from 'expo-file-system'

export type PickedDirectory = {
  uri: string
  name: string
}

type DirectoryPicker = {
  pickDirectoryAsync?: () => Promise<{ uri?: string; name?: string } | null>
}

export async function pickDirectory(): Promise<PickedDirectory | null> {
  if (Platform.OS === 'web') return null
  const directory = (FileSystem as typeof FileSystem & { Directory?: DirectoryPicker }).Directory
  if (!directory?.pickDirectoryAsync) return null
  const result = await directory.pickDirectoryAsync()
  if (!result?.uri) return null
  const segments = result.uri.split('/').filter(Boolean)
  return { uri: result.uri, name: result.name || segments[segments.length - 1] || '新目录' }
}
