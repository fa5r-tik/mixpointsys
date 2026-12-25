using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Net;
using System.Threading;

public class GlobalScannerHook {
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;

    private static HookProc _proc = HookCallback;
    private static IntPtr _hookID = IntPtr.Zero;

    private static StringBuilder _buffer = new StringBuilder();
    private static List<double> _intervals = new List<double>();
    private static DateTime _lastKeyTime = DateTime.Now;
    private static bool _isCollecting = false;
    private static int _charsToErase = 0;
    private static int _firstCharEraseCount = 0;

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const byte VK_BACK = 0x08;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr processId);

    [DllImport("user32.dll")]
    private static extern IntPtr GetKeyboardLayout(uint idThread);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern int ToUnicodeEx(uint wVirtKey, uint wScanCode, byte[] lpKeyState,
        [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pwszBuff, int cchBuff, uint wFlags, IntPtr dwhkl);

    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12; // Alt

    // Tuning Constants
    private const double RAPID_THRESHOLD_MS = 55;
    private const int MIN_SCAN_LENGTH = 6;
    private const double MAX_STDDEV_MS = 14.0;
    private const double RESET_GAP_MS = 200;

    public static void Start() {
        _hookID = SetHook(_proc);
    }

    public static void Stop() {
        if (_hookID != IntPtr.Zero) {
            UnhookWindowsHookEx(_hookID);
            _hookID = IntPtr.Zero;
        }
    }

    private static IntPtr SetHook(HookProc proc) {
        using (Process curProcess = Process.GetCurrentProcess())
        using (ProcessModule curModule = curProcess.MainModule) {
            return SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(curModule.ModuleName), 0);
        }
    }

    private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode >= 0 && (wParam == (IntPtr)WM_KEYDOWN || wParam == (IntPtr)WM_SYSKEYDOWN)) {
            int vkCode = Marshal.ReadInt32(lParam);
            DateTime now = DateTime.Now;
            double diff = (now - _lastKeyTime).TotalMilliseconds;
            _lastKeyTime = now;

            // Long gap -> definitely not a scan burst. Reset.
            if (diff > RESET_GAP_MS) {
                ResetState();
            }

            // Handle ENTER key (vkCode 13)
            if (vkCode == 13) {
                if (_isCollecting && IsScannerBurst()) {
                    string scanned = _buffer.ToString();
                    int countToErase = _charsToErase;
                    ResetState();
                    TriggerScanApi(scanned);

                    // Erase leaked characters asynchronously so the hook callback returns immediately
                    if (countToErase > 0) {
                        ThreadPool.QueueUserWorkItem(new WaitCallback(delegate {
                            SendMultipleBackspaces(countToErase);
                        }));
                    }

                    return (IntPtr)1; // SUPPRESS Enter key from reaching the foreground window
                }
                ResetState();
                return CallNextHookEx(_hookID, nCode, wParam, lParam);
            }

            // Printable character handling
            bool isShift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
            char c = VkToChar(vkCode, isShift);
            if (c != '\0') {
                int keyCharCount = CalculateTypedCharsCount(vkCode, isShift);

                if (diff < RAPID_THRESHOLD_MS) {
                    if (!_isCollecting) {
                        _isCollecting = true;
                        // Include the very first character that started the sequence
                        _charsToErase = _firstCharEraseCount;
                    }
                    _intervals.Add(diff);
                }

                if (_isCollecting) {
                    _buffer.Append(c);
                    _charsToErase += keyCharCount;
                } else {
                    _buffer.Clear();
                    _buffer.Append(c);
                    _firstCharEraseCount = keyCharCount;
                    _charsToErase = 0;
                }
            }
        }
        return CallNextHookEx(_hookID, nCode, wParam, lParam);
    }

    /// <summary>
    /// Calculates the exact number of Unicode characters that Windows outputs
    /// into the active window for this keystroke under the active keyboard layout.
    /// (e.g. In Arabic, Shift+T produces 2 characters "لإ", so count is 2 instead of 1).
    /// </summary>
    private static int CalculateTypedCharsCount(int vkCode, bool isShift) {
        try {
            IntPtr fgHwnd = GetForegroundWindow();
            uint threadId = GetWindowThreadProcessId(fgHwnd, IntPtr.Zero);
            IntPtr layout = GetKeyboardLayout(threadId);

            byte[] keyState = new byte[256];
            if (isShift) keyState[VK_SHIFT] = 0x80;

            StringBuilder sb = new StringBuilder(10);
            int res = ToUnicodeEx((uint)vkCode, 0, keyState, sb, sb.Capacity, 0, layout);
            if (res > 0) {
                return res;
            }
        } catch {}

        // Fallback: If layout cannot be determined, check if active layout might be Arabic
        // In Arabic layout, Shift+T ('لإ'), Shift+B ('لآ'), Shift+G ('لأ') each produce 2 characters
        if (isShift && (vkCode == 84 || vkCode == 66 || vkCode == 71)) {
            // Check if thread or system default is Arabic (Primary language 0x01)
            try {
                IntPtr fgHwnd = GetForegroundWindow();
                uint threadId = GetWindowThreadProcessId(fgHwnd, IntPtr.Zero);
                IntPtr layout = GetKeyboardLayout(threadId);
                int langId = (int)((long)layout & 0x3FF);
                if (langId == 0x01) { // Arabic
                    return 2;
                }
            } catch {}
        }

        return 1;
    }

    private static bool IsScannerBurst() {
        if (_buffer.Length < MIN_SCAN_LENGTH) return false;
        if (_intervals.Count < 3) return false;

        double sum = 0;
        foreach (double v in _intervals) sum += v;
        double mean = sum / _intervals.Count;

        double sqSum = 0;
        foreach (double v in _intervals) sqSum += (v - mean) * (v - mean);
        double stddev = Math.Sqrt(sqSum / _intervals.Count);

        bool isScanner = (stddev < MAX_STDDEV_MS) && (mean < RAPID_THRESHOLD_MS);

        if (isScanner) {
            Console.WriteLine("[Scanner Hook] Detected scan: len=" + _buffer.Length
                + " mean=" + mean.ToString("F1") + "ms stddev=" + stddev.ToString("F1")
                + "ms toErase=" + _charsToErase);
        }

        return isScanner;
    }

    private static void SendMultipleBackspaces(int count) {
        try {
            // Send backspaces with a short delay so the target app processes each backspace
            for (int i = 0; i < count; i++) {
                keybd_event(VK_BACK, 0, 0, UIntPtr.Zero);
                keybd_event(VK_BACK, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
                Thread.Sleep(4);
            }
        } catch {}
    }

    private static void ResetState() {
        _isCollecting = false;
        _buffer.Clear();
        _intervals.Clear();
        _charsToErase = 0;
        _firstCharEraseCount = 0;
    }

    private static char VkToChar(int vkCode, bool isShift) {
        if (vkCode >= 48 && vkCode <= 57) {
            if (isShift) {
                // Shift + numbers: 1->!, 2->@, etc.
                char[] shiftNums = { ')', '!', '@', '#', '$', '%', '^', '&', '*', '(' };
                return shiftNums[vkCode - 48];
            }
            return (char)vkCode;
        }

        if (vkCode >= 65 && vkCode <= 90) return (char)vkCode;
        if (vkCode >= 96 && vkCode <= 105) return (char)(vkCode - 48);
        if (vkCode == 189 || vkCode == 109) return isShift ? '_' : '-';

        // Support OEM & Arabic QWERTY layout keycodes
        if (vkCode == 186) return isShift ? ':' : ';';
        if (vkCode == 219) return isShift ? '{' : '[';
        if (vkCode == 221) return isShift ? '}' : ']';
        if (vkCode == 222) return isShift ? '"' : '\'';
        if (vkCode == 188) return isShift ? '<' : ',';
        if (vkCode == 190) return isShift ? '>' : '.';
        if (vkCode == 191) return isShift ? '?' : '/';

        return '\0';
    }

    private static void TriggerScanApi(string code) {
        try {
            using (WebClient client = new WebClient()) {
                client.Headers[HttpRequestHeader.ContentType] = "application/json";
                string json = "{\"qrCode\":\"" + code + "\"}";
                client.UploadStringAsync(new Uri("http://localhost:3000/api/background-scan"), "POST", json);
            }
            Console.WriteLine("[Scanner Hook] Suppressed & Dispatched Scan: " + code);
        } catch (Exception ex) {
            Console.WriteLine("[Scanner Hook Error] " + ex.Message);
        }
    }

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);
}
