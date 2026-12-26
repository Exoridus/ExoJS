param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$Icon
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class ExoBootstrapIcon {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr BeginUpdateResource(string file, bool deleteResources);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] bytes, uint count);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EndUpdateResource(IntPtr update, bool discard);

    private static void Put(IntPtr update, int type, int name, byte[] data) {
        // The pinned bootstrap has one icon group, in en-US.
        if (!UpdateResource(update, new IntPtr(type), new IntPtr(name), 1033, data, (uint)data.Length))
            throw new Win32Exception();
    }

    public static void Apply(string executable, string icon) {
        const int groupId = 32512;
        if (new FileInfo(icon).Length > 16 * 1024 * 1024) throw new InvalidDataException("Application ICO exceeds 16 MiB.");
        byte[] source = File.ReadAllBytes(icon);
        if (source.Length < 6 || BitConverter.ToUInt16(source, 0) != 0 || BitConverter.ToUInt16(source, 2) != 1)
            throw new InvalidDataException("Expected a Windows ICO file.");

        int count = BitConverter.ToUInt16(source, 4);
        int directoryEnd = 6 + 16 * count;
        if (count < 1 || count > 256 || directoryEnd > source.Length)
            throw new InvalidDataException("Invalid ICO image directory.");

        byte[] group = new byte[6 + 14 * count];
        Buffer.BlockCopy(source, 0, group, 0, 6);
        IntPtr update = BeginUpdateResource(executable, false);
        if (update == IntPtr.Zero) throw new Win32Exception();
        bool complete = false;
        try {
            for (int index = 0; index < count; index++) {
                int entry = 6 + 16 * index;
                uint size = BitConverter.ToUInt32(source, entry + 8);
                uint offset = BitConverter.ToUInt32(source, entry + 12);
                if (offset < directoryEnd || size == 0 || (ulong)offset + size > (ulong)source.Length)
                    throw new InvalidDataException("ICO image extends outside the input.");
                byte[] image = new byte[size];
                Buffer.BlockCopy(source, (int)offset, image, 0, image.Length);
                int resource = index + 1;
                Put(update, 3, resource, image);
                int groupEntry = 6 + 14 * index;
                Buffer.BlockCopy(source, entry, group, groupEntry, 12);
                group[groupEntry + 12] = (byte)resource;
                group[groupEntry + 13] = (byte)(resource >> 8);
            }
            Put(update, 14, groupId, group);
            complete = true;
        } finally {
            if (!EndUpdateResource(update, !complete)) throw new Win32Exception();
        }
    }
}
'@
[ExoBootstrapIcon]::Apply($Executable, $Icon)
