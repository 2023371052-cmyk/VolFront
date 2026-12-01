import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import * as jsQRModule from 'jsqr';
import { VoltexApiService } from '../../services/voltex-api.service';

interface ManualProducto {
  productoId: string | number;
  productoNombre: string;
  codigo: string;
  version: string;
  resumen: string;
  manualUrl?: string;
  fileName?: string | null;
  pasos: string[];
}

@Component({
  selector: 'app-qr-manual-scanner',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './qr-manual-scanner.html',
  styleUrl: './qr-manual-scanner.css'
})
export class QrManualScannerComponent implements OnInit, OnDestroy {
  @ViewChild('qrVideo') qrVideo?: ElementRef<HTMLVideoElement>;
  @ViewChild('qrCanvas') qrCanvas?: ElementRef<HTMLCanvasElement>;

  private readonly backendBaseUrl = 'https://volback-production.up.railway.app';

  facingMode: 'environment' | 'user' = 'environment';
  camaraActiva = false;
  codigoIngresado = '';

  estadoMensaje = '';
  estadoTipo: 'info' | 'success' | 'error' = 'info';
  manualActual: ManualProducto | null = null;

  private mediaStream: MediaStream | null = null;
  private scanTimer: number | null = null;
  private productosCache: any[] = [];
  private detectandoFrame = false;

  constructor(
    private voltexApi: VoltexApiService,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.voltexApi.getProductos().subscribe({
      next: (res: any) => {
        this.productosCache = Array.isArray(res) ? res : res?.data || [];
      },
      error: () => {
        // Si falla, aún podemos consultar directo por ID numérico
      }
    });

    const idParam =
      this.route.snapshot.paramMap.get('productId') ||
      this.route.snapshot.paramMap.get('id');
    if (idParam) {
      this.codigoIngresado = idParam;
      this.procesarCodigo(idParam, false);
    }
  }

  private obtenerJsQR():
    | ((data: Uint8ClampedArray, width: number, height: number, options?: any) => { data: string } | null)
    | null {
    const mod: any = jsQRModule;
    if (typeof mod === 'function') return mod;
    if (mod && typeof mod.default === 'function') return mod.default;
    if (mod && mod.default && typeof mod.default.default === 'function') return mod.default.default;
    return null;
  }

  private normalizarUrlManual(url?: string): string {
    const raw = (url || '').trim();
    if (!raw) return '';

    // Reemplaza http://localhost:PUERTO o http://127.0.0.1:PUERTO por el host de Railway
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(raw)) {
      return raw.replace(
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i,
        this.backendBaseUrl
      );
    }

    // Si viene como ruta relativa (ej. "/uploads/manual.pdf"), le antepone el dominio del backend
    if (raw.startsWith('/')) {
      return `${this.backendBaseUrl}${raw}`;
    }

    return raw;
  }

  async iniciarCamaraQr(): Promise<void> {
    this.detenerCamaraQr();
    this.estadoTipo = 'info';
    this.estadoMensaje = `Solicitando permiso para la ${this.facingMode === 'environment' ? 'cámara trasera' : 'cámara frontal'}...`;
    this.cdr.detectChanges();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.estadoTipo = 'error';
      this.estadoMensaje =
        'Este navegador no soporta acceso a la cámara. Puedes ingresar o simular el código QR abajo.';
      this.cdr.detectChanges();
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: this.facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 }
          },
          audio: false
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
      }

      this.mediaStream = stream;
      this.camaraActiva = true;
      this.cdr.detectChanges();

      const video = this.qrVideo?.nativeElement;
      if (!video) {
        this.estadoTipo = 'error';
        this.estadoMensaje = 'No se encontró el elemento de video en la vista.';
        this.cdr.detectChanges();
        return;
      }

      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.srcObject = this.mediaStream;

      if (video.readyState < 1) {
        await new Promise<void>((resolve) => {
          const onLoaded = () => {
            video.removeEventListener('loadedmetadata', onLoaded);
            resolve();
          };
          video.addEventListener('loadedmetadata', onLoaded);
          window.setTimeout(() => {
            video.removeEventListener('loadedmetadata', onLoaded);
            resolve();
          }, 1500);
        });
      }

      await video.play();

      this.estadoTipo = 'success';
      this.estadoMensaje = `Permiso concedido (${this.facingMode === 'environment' ? 'cámara trasera' : 'cámara frontal'}). Enfoca el código QR.`;
      this.cdr.detectChanges();
      this.iniciarDeteccion();
    } catch (error: any) {
      this.detenerCamaraQr();
      this.estadoTipo = 'error';

      if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError') {
        this.estadoMensaje =
          'Permiso de cámara denegado. Habilítalo en el navegador o introduce el código manualmente.';
      } else if (error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError') {
        this.estadoMensaje = 'No se encontró ninguna cámara disponible en este dispositivo.';
      } else {
        this.estadoMensaje = `Error al iniciar cámara (${error?.name || 'Error'}: ${error?.message || 'sin detalle'}).`;
      }
      this.cdr.detectChanges();
    }
  }

  detenerCamaraQr(): void {
    if (this.scanTimer !== null) {
      window.clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    this.detectandoFrame = false;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.qrVideo?.nativeElement) {
      this.qrVideo.nativeElement.srcObject = null;
    }
    this.camaraActiva = false;
  }

  private iniciarDeteccion(): void {
    const BarcodeDetectorApi = (window as any).BarcodeDetector;
    const detector = BarcodeDetectorApi ? new BarcodeDetectorApi({ formats: ['qr_code'] }) : null;
    const jsQR = this.obtenerJsQR();

    this.scanTimer = window.setInterval(async () => {
      if (this.detectandoFrame || !this.camaraActiva) return;

      const video = this.qrVideo?.nativeElement;
      const canvas = this.qrCanvas?.nativeElement;
      if (!video || video.readyState < 2 || !canvas || !video.videoWidth || !video.videoHeight) {
        return;
      }

      this.detectandoFrame = true;
      try {
        if (detector) {
          try {
            const codigos = await detector.detect(video);
            if (codigos && codigos.length > 0 && codigos[0].rawValue) {
              const valor = String(codigos[0].rawValue).trim();
              if (valor) {
                this.codigoIngresado = valor;
                this.cdr.detectChanges();
                this.procesarCodigo(valor, true);
                return;
              }
            }
          } catch {
            // Continúa hacia fallback jsQR
          }
        }

        if (jsQR) {
          const maxWidth = 640;
          const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);

          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const resultadoQr = jsQR(imageData.data, imageData.width, imageData.height, {
              inversionAttempts: 'attemptBoth'
            });

            if (resultadoQr?.data) {
              const valor = String(resultadoQr.data).trim();
              if (valor) {
                this.codigoIngresado = valor;
                this.cdr.detectChanges();
                this.procesarCodigo(valor, true);
              }
            }
          }
        }
      } finally {
        this.detectandoFrame = false;
      }
    }, 300);
  }

  private resolverProductId(rawValue: string): number | null {
    const limpio = rawValue.trim();

    const matchRuta = limpio.match(/\/manual\/(\d+)/i);
    if (matchRuta) {
      return Number(matchRuta[1]);
    }

    try {
      if (limpio.startsWith('http://') || limpio.startsWith('https://')) {
        const url = new URL(limpio);
        const qId = url.searchParams.get('productId') || url.searchParams.get('id');
        if (qId && /^\d+$/.test(qId)) {
          return Number(qId);
        }
      }
    } catch {
      // Ignora URL mal formada
    }

    if (/^\d+$/.test(limpio)) {
      return Number(limpio);
    }

    const term = limpio.toLowerCase();
    const prod = this.productosCache.find((item: any) => {
      const matchSku = String(item?.sku ?? '').toLowerCase() === term;
      const matchNombre = String(item?.name ?? item?.nombre ?? '').toLowerCase() === term;
      return matchSku || matchNombre;
    });

    return prod?.id ? Number(prod.id) : null;
  }

  procesarCodigo(rawValue: string, desdeCamara = false): void {
    const limpio = (rawValue || '').trim();
    if (!limpio) {
      this.estadoTipo = 'error';
      this.estadoMensaje =
        'Escribe o escanea un código QR (ID de producto, SKU o nombre) para consultar el manual.';
      this.manualActual = null;
      this.cdr.detectChanges();
      return;
    }

    const productId = this.resolverProductId(limpio);
    if (!productId) {
      this.estadoTipo = 'error';
      this.estadoMensaje = `No se pudo identificar un ID de producto válido para "${limpio}".`;
      this.manualActual = null;
      this.cdr.detectChanges();
      return;
    }

    const apiAny = this.voltexApi as any;
    if (!apiAny.getManualPorProducto) {
      this.estadoTipo = 'error';
      this.estadoMensaje = 'Falta el método getManualPorProducto en VoltexApiService.';
      this.cdr.detectChanges();
      return;
    }

    this.estadoTipo = 'info';
    this.estadoMensaje = `Consultando manual del producto #${productId}...`;
    this.cdr.detectChanges();

    apiAny.getManualPorProducto(productId).subscribe({
      next: (manualBD: any) => {
        if (desdeCamara) {
          this.detenerCamaraQr();
        }

        const prod = manualBD?.product || this.productosCache.find((p: any) => p.id === productId);
        const nombreProd = prod?.name || prod?.nombre || `Producto #${productId}`;
        const skuProd = prod?.sku || `ID-${productId}`;

        this.manualActual = {
          productoId: manualBD?.productId ?? productId,
          productoNombre: nombreProd,
          codigo: String(skuProd).toUpperCase(),
          version: manualBD?.title || 'Manual Técnico Oficial',
          resumen:
            manualBD?.notes ||
            prod?.notas_instalacion ||
            prod?.description ||
            `Guía técnica y de uso para ${nombreProd}.`,
          manualUrl: this.normalizarUrlManual(manualBD?.manualUrl),
          fileName: manualBD?.fileName || null,
          pasos: [
            'Verifica que el vehículo esté apagado y la batería desconectada antes de intervenir.',
            'Revisa el manual vinculado y respeta los torques, conexiones y especificaciones del kit.',
            'Realiza una inspección visual y de pruebas iniciales antes de la operación normal.'
          ]
        };

        this.estadoTipo = 'success';
        this.estadoMensaje = `QR leído correctamente. Manual encontrado para "${nombreProd}".`;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.manualActual = null;
        this.estadoTipo = 'error';
        this.estadoMensaje =
          err?.status === 404
            ? `No hay un manual registrado en la base de datos para el producto #${productId}.`
            : `Error al consultar el manual del producto #${productId}.`;
        this.cdr.detectChanges();
      }
    });
  }

  ngOnDestroy(): void {
    this.detenerCamaraQr();
  }
}