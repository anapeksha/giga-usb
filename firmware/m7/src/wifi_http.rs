//! Bounded HTTP admission only; radio and NOR work outlive request cancellation.
use crate::assets::Assets;
use embassy_time::{Duration, with_timeout};
use m7::{
    wifi_control::{Request, trusted_origin},
    wifi_credentials::Credentials,
};
use picoserve::{
    io::Read,
    response::{IntoResponse, Response, ResponseWriter, StatusCode},
    routing::RequestHandlerService,
};

pub struct WifiService(pub &'static Assets);
impl RequestHandlerService<(), picoserve::request::Path<'_>> for WifiService {
    async fn call_request_handler_service<R: Read, W: ResponseWriter<Error = R::Error>>(
        &self,
        _: &(),
        path: picoserve::request::Path<'_>,
        mut request: picoserve::request::Request<'_, R>,
        writer: W,
    ) -> Result<picoserve::ResponseSent, W::Error> {
        let mut code = StatusCode::OK;
        let mut error = None;
        if path == "/api/wifi/status" {
            if request.parts.method() != "GET" {
                code = StatusCode::METHOD_NOT_ALLOWED;
                error = Some("GET required");
            }
        } else if request.parts.method() != "POST" {
            code = StatusCode::METHOD_NOT_ALLOWED;
            error = Some("POST required");
        } else {
            let h = request.parts.headers();
            if !trusted_origin(
                self.0.wifi.current_ip(),
                h.get("Origin").map(|v| v.as_raw()),
            ) || h.get("X-GigaUSB-Wifi").map(|v| v.as_raw()) != Some(b"1")
                || h.get("Content-Type").map(|v| v.as_raw()) != Some(b"application/json")
            {
                code = StatusCode::FORBIDDEN;
                error = Some("Wi-Fi Origin/type/header rejected");
            } else {
                let length = request.body_connection.content_length();
                let connect = path == "/api/wifi/connect";
                if length > 512 || (connect && length == 0) || (!connect && length != 0) {
                    code = StatusCode::BAD_REQUEST;
                    error = Some("invalid body length");
                } else {
                    let mut bytes = [0; 512];
                    let mut reader = request.body_connection.body().reader();
                    let complete = with_timeout(Duration::from_secs(5), async {
                        let mut done = 0;
                        while done < length {
                            match reader.read(&mut bytes[done..length]).await {
                                Ok(n) if n > 0 => done += n,
                                _ => return false,
                            }
                        }
                        true
                    })
                    .await
                        == Ok(true);
                    let work = if !complete {
                        None
                    } else if connect {
                        serde_json_core::from_slice::<Credentials>(&bytes[..length])
                            .ok()
                            .filter(|(c, used)| {
                                c.valid()
                                    && bytes[*used..length].iter().all(u8::is_ascii_whitespace)
                            })
                            .map(|(c, _)| Request::Connect(c))
                    } else {
                        Some(Request::Forget)
                    };
                    // Clear the request copy before any response work; flash remains plaintext.
                    bytes.fill(0);
                    match work {
                        None => {
                            code = StatusCode::BAD_REQUEST;
                            error = Some("invalid credentials/body");
                        }
                        Some(work) => {
                            if self.0.wifi.admit(
                                work,
                                &self.0.control,
                                embassy_time::Instant::now().as_millis(),
                            ) {
                                code = StatusCode::ACCEPTED;
                            } else {
                                code = StatusCode::CONFLICT;
                                error = Some("Wi-Fi busy or OTA active");
                            }
                        }
                    }
                }
            }
        }
        let mut bytes = [0; 768];
        let length = if let Some(error) = error {
            #[derive(serde::Serialize)]
            struct Failure<'a> {
                error: &'a str,
            }
            serde_json_core::to_slice(&Failure { error }, &mut bytes).expect("bounded error")
        } else {
            serde_json_core::to_slice(&self.0.wifi.status(), &mut bytes)
                .expect("bounded Wi-Fi status")
        };
        let body = core::str::from_utf8(&bytes[..length]).expect("JSON UTF8");
        Response::new(code, crate::http::Events(body))
            .with_header("Cache-Control", "no-store")
            .write_to(request.body_connection.finalize().await?, writer)
            .await
    }
}
