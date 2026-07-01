using System;
using System.IO;
using System.Net;
using System.Text;
using System.Collections.Generic;

namespace AurumSmcServer
{
    class Program
    {
        private static string RootDirectory = AppDomain.CurrentDomain.BaseDirectory;
        private static string HistoryFilePath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "trade_history.json");

        static void Main(string[] args)
        {
            int port = 3000;
            if (args.Length > 0)
            {
                int.TryParse(args[0], out port);
            }

            HttpListener listener = new HttpListener();
            listener.Prefixes.Add(string.Format("http://localhost:{0}/", port));
            
            try
            {
                listener.Start();
                Console.WriteLine("====================================================");
                Console.WriteLine("AURUM SMC C# Web Server started successfully!");
                Console.WriteLine("Server URL: http://localhost:{0}", port);
                Console.WriteLine("Serving files from: {0}", RootDirectory);
                Console.WriteLine("Persistent log: {0}", HistoryFilePath);
                Console.WriteLine("Press Ctrl+C to stop the server.");
                Console.WriteLine("====================================================");
            }
            catch (Exception ex)
            {
                Console.WriteLine("❌ ERROR starting server: " + ex.Message);
                Console.WriteLine("Try running with administrative privileges or using a different port.");
                return;
            }

            // Keep listening in a loop
            while (true)
            {
                try
                {
                    HttpListenerContext context = listener.GetContext();
                    System.Threading.ThreadPool.QueueUserWorkItem(o => HandleRequest(context));
                }
                catch (Exception ex)
                {
                    Console.WriteLine("Request error: " + ex.Message);
                }
            }
        }

        private static void HandleRequest(HttpListenerContext context)
        {
            HttpListenerRequest request = context.Request;
            HttpListenerResponse response = context.Response;

            // Handle CORS
            response.Headers.Add("Access-Control-Allow-Origin", "*");
            response.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
            response.Headers.Add("Access-Control-Allow-Headers", "Content-Type");

            if (request.HttpMethod == "OPTIONS")
            {
                response.StatusCode = 200;
                response.Close();
                return;
            }

            string rawPath = request.Url.LocalPath;
            Console.WriteLine("[{0}] {1} {2}", DateTime.Now.ToString("HH:mm:ss"), request.HttpMethod, rawPath);

            // Routing
            try
            {
                if (rawPath == "/api/signals/history" && request.HttpMethod == "GET")
                {
                    ServeHistory(response);
                }
                else if (rawPath == "/api/signals/log" && request.HttpMethod == "POST")
                {
                    LogNewTrade(request, response);
                }
                else if (rawPath == "/api/signals/update" && request.HttpMethod == "POST")
                {
                    UpdateTrade(request, response);
                }
                else if (rawPath == "/api/signals/clear" && request.HttpMethod == "POST")
                {
                    ClearHistory(response);
                }
                else
                {
                    ServeStaticFile(rawPath, response);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("Handler error: " + ex.ToString());
                SendJsonError(response, 500, ex.Message);
            }
        }

        private static void ServeStaticFile(string path, HttpListenerResponse response)
        {
            if (path == "/" || string.IsNullOrEmpty(path))
            {
                path = "/index.html";
            }

            string filePath = Path.Combine(RootDirectory, path.TrimStart('/').Replace('/', Path.DirectorySeparatorChar));

            // Fallback for SPA routing to index.html if file doesn't exist
            if (!File.Exists(filePath))
            {
                filePath = Path.Combine(RootDirectory, "index.html");
            }

            try
            {
                byte[] buffer = File.ReadAllBytes(filePath);
                response.ContentType = GetContentType(filePath);
                response.ContentLength64 = buffer.Length;
                response.OutputStream.Write(buffer, 0, buffer.Length);
                response.StatusCode = 200;
            }
            catch (Exception)
            {
                response.StatusCode = 404;
                byte[] errBuffer = Encoding.UTF8.GetBytes("404 File Not Found");
                response.OutputStream.Write(errBuffer, 0, errBuffer.Length);
            }
            finally
            {
                response.Close();
            }
        }

        private static void ServeHistory(HttpListenerResponse response)
        {
            string content = "{\"trades\":[]}";
            if (File.Exists(HistoryFilePath))
            {
                content = File.ReadAllText(HistoryFilePath, Encoding.UTF8);
            }

            byte[] buffer = Encoding.UTF8.GetBytes(content);
            response.ContentType = "application/json; charset=utf-8";
            response.ContentLength64 = buffer.Length;
            response.OutputStream.Write(buffer, 0, buffer.Length);
            response.StatusCode = 200;
            response.Close();
        }

        private static void LogNewTrade(HttpListenerRequest request, HttpListenerResponse response)
        {
            string body = ReadRequestBody(request);
            
            string id = GetJsonValue(body, "id");
            string symbol = GetJsonValue(body, "symbol");
            string verdict = GetJsonValue(body, "verdict");
            string timeframe = GetJsonValue(body, "timeframe");
            double entry = ParseDouble(GetJsonValue(body, "entry"));
            double sl = ParseDouble(GetJsonValue(body, "sl"));
            double tp1 = ParseDouble(GetJsonValue(body, "tp1"));
            double tp2 = ParseDouble(GetJsonValue(body, "tp2"));
            double tp3 = ParseDouble(GetJsonValue(body, "tp3"));
            double rr = ParseDouble(GetJsonValue(body, "rr"));
            string time = GetJsonValue(body, "time");

            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(symbol))
            {
                SendJsonError(response, 400, "Missing required trade details");
                return;
            }

            lock (HistoryFilePath)
            {
                List<Trade> trades = LoadTrades();
                
                // Avoid duplicates
                if (trades.Exists(t => t.id == id))
                {
                    SendJsonResponse(response, "{\"success\":true,\"message\":\"Already logged\"}");
                    return;
                }

                Trade newTrade = new Trade
                {
                    id = id,
                    symbol = symbol,
                    verdict = verdict,
                    timeframe = timeframe,
                    entry = entry,
                    sl = sl,
                    tp1 = tp1,
                    tp2 = tp2,
                    tp3 = tp3,
                    rr = rr,
                    time = string.IsNullOrEmpty(time) ? DateTime.UtcNow.ToString("o") : time,
                    status = "ACTIVE",
                    exitPrice = null,
                    exitTime = null,
                    rResult = 0.0
                };

                trades.Add(newTrade);
                SaveTrades(trades);

                Console.WriteLine("[TRADE LOGGED] Simulated active setup: {0} {1} @ ${2}", verdict, symbol, entry);
                SendJsonResponse(response, "{\"success\":true}");
            }
        }

        private static void UpdateTrade(HttpListenerRequest request, HttpListenerResponse response)
        {
            string body = ReadRequestBody(request);
            string id = GetJsonValue(body, "id");
            string status = GetJsonValue(body, "status");
            string exitPriceStr = GetJsonValue(body, "exitPrice");
            string exitTime = GetJsonValue(body, "exitTime");
            string rResultStr = GetJsonValue(body, "rResult");

            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(status))
            {
                SendJsonError(response, 400, "Missing trade id or status");
                return;
            }

            lock (HistoryFilePath)
            {
                List<Trade> trades = LoadTrades();
                int idx = trades.FindIndex(t => t.id == id);
                if (idx == -1)
                {
                    SendJsonError(response, 404, "Trade not found");
                    return;
                }

                Trade trade = trades[idx];
                trade.status = status;
                
                if (!string.IsNullOrEmpty(exitPriceStr) && exitPriceStr != "null")
                {
                    trade.exitPrice = ParseDouble(exitPriceStr);
                }
                
                trade.exitTime = string.IsNullOrEmpty(exitTime) || exitTime == "null" ? DateTime.UtcNow.ToString("o") : exitTime;
                
                if (!string.IsNullOrEmpty(rResultStr) && rResultStr != "null")
                {
                    trade.rResult = ParseDouble(rResultStr);
                }

                SaveTrades(trades);
                Console.WriteLine("[TRADE UPDATED] Setup {0} ({1}) updated to {2}. Result: {3:F1}R", id, trade.symbol, status, trade.rResult);
                SendJsonResponse(response, "{\"success\":true}");
            }
        }

        private static void ClearHistory(HttpListenerResponse response)
        {
            lock (HistoryFilePath)
            {
                SaveTrades(new List<Trade>());
                Console.WriteLine("[TRADE LOGGED] Simulator history cleared.");
                SendJsonResponse(response, "{\"success\":true}");
            }
        }

        // Helpers
        private static string ReadRequestBody(HttpListenerRequest request)
        {
            using (var reader = new StreamReader(request.InputStream, request.ContentEncoding))
            {
                return reader.ReadToEnd();
            }
        }

        private static string GetJsonValue(string json, string key)
        {
            string pattern = "\"" + key + "\":";
            int idx = json.IndexOf(pattern);
            if (idx == -1) return null;
            int start = idx + pattern.Length;
            
            while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
            if (start >= json.Length) return null;
            
            if (json[start] == '"')
            {
                start++;
                int end = json.IndexOf('"', start);
                if (end == -1) return null;
                return json.Substring(start, end - start);
            }
            else
            {
                int end = start;
                while (end < json.Length && json[end] != ',' && json[end] != '}' && json[end] != ']') end++;
                return json.Substring(start, end - start).Trim();
            }
        }

        private static double ParseDouble(string s)
        {
            if (string.IsNullOrEmpty(s) || s == "null") return 0;
            double val;
            if (double.TryParse(s, System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out val))
            {
                return val;
            }
            return 0;
        }

        private static List<Trade> LoadTrades()
        {
            var list = new List<Trade>();
            if (!File.Exists(HistoryFilePath)) return list;
            string content = File.ReadAllText(HistoryFilePath, Encoding.UTF8);
            
            int idx = 0;
            while (true)
            {
                int start = content.IndexOf('{', idx);
                if (start == -1) break;
                int end = content.IndexOf('}', start);
                if (end == -1) break;
                
                string tJson = content.Substring(start, end - start + 1);
                Trade t = new Trade
                {
                    id = GetJsonValue(tJson, "id"),
                    symbol = GetJsonValue(tJson, "symbol"),
                    verdict = GetJsonValue(tJson, "verdict"),
                    timeframe = GetJsonValue(tJson, "timeframe"),
                    entry = ParseDouble(GetJsonValue(tJson, "entry")),
                    sl = ParseDouble(GetJsonValue(tJson, "sl")),
                    tp1 = ParseDouble(GetJsonValue(tJson, "tp1")),
                    tp2 = ParseDouble(GetJsonValue(tJson, "tp2")),
                    tp3 = ParseDouble(GetJsonValue(tJson, "tp3")),
                    rr = ParseDouble(GetJsonValue(tJson, "rr")),
                    time = GetJsonValue(tJson, "time"),
                    status = GetJsonValue(tJson, "status")
                };

                string ep = GetJsonValue(tJson, "exitPrice");
                if (ep != null && ep != "null") t.exitPrice = ParseDouble(ep);
                
                string et = GetJsonValue(tJson, "exitTime");
                if (et != null && et != "null") t.exitTime = et;
                
                t.rResult = ParseDouble(GetJsonValue(tJson, "rResult"));
                list.Add(t);
                
                idx = end + 1;
            }
            return list;
        }

        private static void SaveTrades(List<Trade> list)
        {
            StringBuilder sb = new StringBuilder();
            sb.AppendLine("{");
            sb.AppendLine("  \"trades\": [");
            for (int i = 0; i < list.Count; i++)
            {
                string tJson = list[i].ToJson();
                string[] lines = tJson.Split('\n');
                for (int j = 0; j < lines.Length; j++)
                {
                    sb.Append("    " + lines[j]);
                    if (j == lines.Length - 1 && i < list.Count - 1)
                    {
                        sb.AppendLine(",");
                    }
                    else
                    {
                        sb.AppendLine();
                    }
                }
            }
            sb.AppendLine("  ]");
            sb.AppendLine("}");
            File.WriteAllText(HistoryFilePath, sb.ToString(), Encoding.UTF8);
        }

        private static void SendJsonResponse(HttpListenerResponse response, string json)
        {
            byte[] buffer = Encoding.UTF8.GetBytes(json);
            response.ContentType = "application/json; charset=utf-8";
            response.ContentLength64 = buffer.Length;
            response.OutputStream.Write(buffer, 0, buffer.Length);
            response.StatusCode = 200;
            response.Close();
        }

        private static void SendJsonError(HttpListenerResponse response, int statusCode, string message)
        {
            response.StatusCode = statusCode;
            SendJsonResponse(response, string.Format("{{\"error\":\"{0}\"}}", message));
        }

        private static string GetContentType(string filePath)
        {
            string ext = Path.GetExtension(filePath).ToLower();
            switch (ext)
            {
                case ".html": return "text/html; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".svg": return "image/svg+xml";
                case ".ico": return "image/x-icon";
                default: return "application/octet-stream";
            }
        }
    }

    class Trade
    {
        public string id;
        public string symbol;
        public string verdict;
        public string timeframe;
        public double entry;
        public double sl;
        public double tp1;
        public double tp2;
        public double tp3;
        public double rr;
        public string time;
        public string status;
        public double? exitPrice;
        public string exitTime;
        public double rResult;

        public string ToJson()
        {
            return string.Format(
                "{{\n" +
                "  \"id\": \"{0}\",\n" +
                "  \"symbol\": \"{1}\",\n" +
                "  \"verdict\": \"{2}\",\n" +
                "  \"timeframe\": \"{3}\",\n" +
                "  \"entry\": {4},\n" +
                "  \"sl\": {5},\n" +
                "  \"tp1\": {6},\n" +
                "  \"tp2\": {7},\n" +
                "  \"tp3\": {8},\n" +
                "  \"rr\": {9},\n" +
                "  \"time\": \"{10}\",\n" +
                "  \"status\": \"{11}\",\n" +
                "  \"exitPrice\": {12},\n" +
                "  \"exitTime\": {13},\n" +
                "  \"rResult\": {14}\n" +
                "}}",
                id, symbol, verdict, timeframe,
                entry.ToString(System.Globalization.CultureInfo.InvariantCulture),
                sl.ToString(System.Globalization.CultureInfo.InvariantCulture),
                tp1.ToString(System.Globalization.CultureInfo.InvariantCulture),
                tp2.ToString(System.Globalization.CultureInfo.InvariantCulture),
                tp3.ToString(System.Globalization.CultureInfo.InvariantCulture),
                rr.ToString(System.Globalization.CultureInfo.InvariantCulture),
                time, status,
                exitPrice.HasValue ? exitPrice.Value.ToString(System.Globalization.CultureInfo.InvariantCulture) : "null",
                exitTime != null ? "\"" + exitTime + "\"" : "null",
                rResult.ToString(System.Globalization.CultureInfo.InvariantCulture)
            );
        }
    }
}
