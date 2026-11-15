import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  UnauthorizedException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SessionStatus, DiscountType, PaymentMode } from '@prisma/client';
import { CreateSessionDto } from './dto/create-session.dto.js';
import { CloseSessionDto } from './dto/close-session.dto.js';
import { AssignStylistDto } from './dto/assign-stylist.dto.js';
import { freeHaircutIndex, isFreeVisitNext } from '../../common/loyalty.js';
import { BillDiscount, billDiscount, wholeBillDiscount } from '../../common/discount.js';
import { WhatsappService } from '../../whatsapp/whatsapp.service.js';
import { BillGst, billGst, financialYear, GstConfig, invoiceNumber as makeInvoiceNumber, deriveInvoicePrefix, GstMode, modeOfService, serviceBuckets } from '../../common/gst.js';
import { GstSettings } from '../../common/gst-settings.service.js';

/** The GST terms a bill is worked out under: today's settings for a new bill, the bill's own for an edit. */
type GstTerms = Pick<GstConfig, 'gstin' | 'services' | 'products' | 'serviceModes'>;

/** Another request closed this bill first. */
class AlreadyClosed extends Error {}
/** The customer's visit number turned out different from the first guess, so the bill must be made again. */
class FreeVisitChanged extends Error {
  constructor(readonly free: boolean) {
    super('free visit changed');
  }
}

/** The service ids that have a given mode, for the lists kept on a bill. */
const idsWithMode = (terms: GstTerms | null, mode: GstMode): string[] =>
  terms ? Object.entries(terms.serviceModes).filter(([, m]) => m === mode).map(([id]) => id) : [];

@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly whatsapp?: WhatsappService,
    @Optional() private readonly gstSettings?: GstSettings,
  ) {}

  /**
   * The letters this branch's invoice numbers start with. Made from the branch name the first time it is needed and
   * kept for good (never changed afterwards, so the series stays one series). Different for every branch.
   */
  private async invoicePrefixFor(branchId: string): Promise<string> {
    const read = () => this.prisma.branch.findUnique({ where: { id: branchId }, select: { invoicePrefix: true, name: true, code: true } });
    let branch = await read();
    if (!branch) throw new BadRequestException('Branch is inactive or not found.');
    for (let attempt = 0; !branch.invoicePrefix && attempt < 5; attempt += 1) {
      const taken = (await this.prisma.branch.findMany({ where: { invoicePrefix: { not: null } }, select: { invoicePrefix: true } })).map(
        (b) => b.invoicePrefix as string,
      );
      try {
        // Only fills a branch that has none, so two bills closing at once cannot give it two prefixes.
        await this.prisma.branch.updateMany({
          where: { id: branchId, invoicePrefix: null },
          data: { invoicePrefix: deriveInvoicePrefix(branch.name, branch.code, taken) },
        });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e; // another branch took that prefix a moment ago: try the next
      }
      branch = (await read()) ?? branch;
    }
    if (!branch.invoicePrefix) throw new BadRequestException('Could not set up this branch\'s invoice numbers. Please try again.');
    return branch.invoicePrefix;
  }

  /** GST terms for a new bill, or null when GST is switched off. */
  private async currentGst(branchId: string): Promise<GstTerms | null> {
    const cfg = await this.gstSettings?.getForBranch(branchId);
    return cfg?.enabled
      ? { gstin: cfg.gstin, services: cfg.services, products: cfg.products, serviceModes: cfg.serviceModes }
      : null;
  }

  /** The terms an issued invoice was made under (kept on the bill), so editing it never changes its rates. */
  private billTerms(s: any): GstTerms | null {
    if (!s?.invoiceNumber || !s.gstin) return null;
    return {
      gstin: s.gstin,
      services: { rate: Number(s.gstServicesRate), inclusive: !!s.gstServicesInclusive },
      products: { rate: Number(s.gstProductsRate), inclusive: !!s.gstProductsInclusive },
      // The modes the bill was issued with: services listed as inside the price or with no GST; the rest were on top.
      serviceModes: {
        ...Object.fromEntries((Array.isArray(s.gstInclusiveServices) ? s.gstInclusiveServices : []).map((id: string) => [id, 'INCLUDED_IN_PRICE'])),
        ...Object.fromEntries((Array.isArray(s.gstExemptServices) ? s.gstExemptServices : []).map((id: string) => [id, 'NO_GST'])),
      } as Record<string, GstMode>,
    };
  }

  /** The GST columns of a bill (all zero when GST is not applied). */
  private gstColumns(gst: BillGst | null, terms: GstTerms | null) {
    return {
      gstin: terms?.gstin ?? null,
      gstInclusiveServices: idsWithMode(terms, 'INCLUDED_IN_PRICE'),
      gstExemptServices: idsWithMode(terms, 'NO_GST'),
      gstServicesExempt: gst?.services.exempt ?? 0,
      gstServicesRate: terms ? terms.services.rate : 0,
      // True when every service on the bill had its GST inside the price (used only for the label on the bill).
      gstServicesInclusive: gst?.services.inclusive ?? false,
      gstServicesTaxable: gst?.services.taxable ?? 0,
      gstServicesCgst: gst?.services.cgst ?? 0,
      gstServicesSgst: gst?.services.sgst ?? 0,
      gstProductsRate: terms ? terms.products.rate : 0,
      gstProductsInclusive: terms ? terms.products.inclusive : false,
      gstProductsTaxable: gst?.products.taxable ?? 0,
      gstProductsCgst: gst?.products.cgst ?? 0,
      gstProductsSgst: gst?.products.sgst ?? 0,
    };
  }

  private async resolveBranchContext(reqUser: any) {
    if (!reqUser) {
      throw new UnauthorizedException('Authentication required.');
    }

    let branchId = reqUser.branchId;

    if (!branchId && (reqUser.id || reqUser.sub)) {
      const userId = reqUser.id || reqUser.sub;
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { branchId: true },
      });
      if (user?.branchId) {
        branchId = user.branchId;
      }
    }

    if (!branchId) {
      throw new BadRequestException(
        'Branch context could not be identified from authentication token.',
      );
    }

    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
    });

    if (!branch || !branch.isActive) {
      throw new BadRequestException('Branch is inactive or not found.');
    }

    return { branchId: branch.id, branchName: branch.name, branch };
  }

  private normalizePhone(phone?: string | null): string | null {
    if (!phone || typeof phone !== 'string') return null;
    const digits = phone.replace(/\D/g, '');
    if (digits.length === 10) return digits;
    if (digits.length > 10 && digits.startsWith('91')) return digits.slice(-10);
    return digits || null;
  }

  private round2(val: number): number {
    return Math.round((val + Number.EPSILON) * 100) / 100;
  }

  /** Delivery state of this bill's WhatsApp message (see WhatsappService.billStatus). */
  async getBillWhatsappStatus(reqUser: any, sessionId: string) {
    const { branchId } = await this.resolveBranchContext(reqUser);
    return (await this.whatsapp?.billStatus(sessionId, branchId)) ?? { status: 'none' as const };
  }

  /** The closed bill as a picture (PNG); only for a bill of the caller's own branch. */
  async getBillImage(reqUser: any, sessionId: string): Promise<Buffer> {
    const { branchId } = await this.resolveBranchContext(reqUser);
    const png = await this.whatsapp?.billImage(sessionId, branchId);
    if (!png) throw new NotFoundException('That bill was not found, or it has not been closed yet.');
    return png;
  }

  /** The GST breakdown printed on a bill, from the figures saved with it. */
  private gstOutput(session: any) {
    const part = (side: 'Services' | 'Products') => ({
      rate: Number(session[`gst${side}Rate`]),
      inclusive: !!session[`gst${side}Inclusive`],
      taxable: Number(session[`gst${side}Taxable`]),
      cgst: Number(session[`gst${side}Cgst`]),
      sgst: Number(session[`gst${side}Sgst`]),
    });
    const services = { ...part('Services'), exempt: Number(session.gstServicesExempt ?? 0) };
    const products = part('Products');
    const cgst = this.round2(services.cgst + products.cgst);
    const sgst = this.round2(services.sgst + products.sgst);
    return {
      services,
      products,
      /** The services whose price included the GST on this bill, and those that had no GST (the rest had it added on top). */
      inclusiveServiceIds: Array.isArray(session.gstInclusiveServices) ? session.gstInclusiveServices : [],
      exemptServiceIds: Array.isArray(session.gstExemptServices) ? session.gstExemptServices : [],
      taxable: this.round2(services.taxable + products.taxable),
      cgst,
      sgst,
      tax: this.round2(cgst + sgst),
    };
  }

  public formatSessionOutput(session: any) {
    if (!session) return null;
    const startedAt = session.startedAt || session.createdAt;
    const endAt = session.closedAt || new Date();
    const durationMin = startedAt
      ? Math.max(
          0,
          Math.round(
            (new Date(endAt).getTime() - new Date(startedAt).getTime()) / 60000,
          ),
        )
      : null;

    return {
      id: session.id,
      branchId: session.branchId,
      branch: session.branch
        ? {
            id: session.branch.id,
            name: session.branch.name,
            code: session.branch.code,
          }
        : undefined,
      stylistId: session.stylistId ?? null,
      stylist: session.stylist
        ? {
            id: session.stylist.id,
            name: session.stylist.name,
          }
        : null,
      customerId: session.customerId ?? null,
      customer: session.customer
        ? {
            id: session.customer.id,
            name: session.customer.name,
            phone: session.customer.phone,
            qualifyingCompletedSessionsCount:
              session.customer.qualifyingCompletedSessionsCount,
            rewardEarned: session.customer.rewardEarned,
            nextRewardSessionsRemaining:
              6 - (session.customer.qualifyingCompletedSessionsCount % 6 || 6),
          }
        : null,
      customerName: session.customerName,
      customerMobile: session.customerMobile ?? null,
      status: session.status,
      subtotal: Number(session.subtotal),
      discountType: session.discountType,
      discountValue: Number(session.discountValue),
      discountAmount: Number(session.discountAmount),
      serviceDiscountType: session.serviceDiscountType ?? DiscountType.NONE,
      serviceDiscountValue: Number(session.serviceDiscountValue ?? 0),
      serviceDiscountAmount: Number(session.serviceDiscountAmount ?? 0),
      productDiscountType: session.productDiscountType ?? DiscountType.NONE,
      productDiscountValue: Number(session.productDiscountValue ?? 0),
      productDiscountAmount: Number(session.productDiscountAmount ?? 0),
      tipAmount: Number(session.tipAmount),
      totalAmount: Number(session.totalAmount),
      invoiceNumber: session.invoiceNumber ?? null,
      gstin: session.gstin ?? null,
      gst: session.invoiceNumber ? this.gstOutput(session) : null,
      paymentMode: session.paymentMode ?? null,
      startedAt: session.startedAt ?? null,
      closedAt: session.closedAt ?? null,
      durationMin,
      isLoyaltyCounted: session.isLoyaltyCounted ?? false,
      // Billed: was it the free-haircut visit. Still open: would it be, going by the customer's visits so far.
      isFreeVisit:
        session.status === SessionStatus.ACTIVE
          ? !!session.customer && isFreeVisitNext(session.customer.qualifyingCompletedSessionsCount)
          : (session.isFreeVisit ?? false),
      isEdited: session.isEdited ?? false,
      editedAt: session.editedAt ?? null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      services: session.services
        ? session.services.map((s: any) => ({
            id: s.id,
            servicePricingId: s.servicePricingId ?? null,
            serviceName: s.serviceName,
            price: Number(s.price),
            isCustom: s.isCustom,
            createdAt: s.createdAt,
          }))
        : [],
      products: session.products
        ? session.products.map((p: any) => ({
            id: p.id,
            productName: p.productName,
            price: Number(p.price),
            paymentMode: p.paymentMode,
            createdAt: p.createdAt,
          }))
        : [],
    };
  }

  async listEligibleStylists(reqUser: any) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const stylists = await this.prisma.user.findMany({
      where: {
        branchId,
        isActive: true,
        role: {
          name: { in: ['STYLIST', 'MANAGER'] },
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: { select: { id: true, name: true } },
      },
      orderBy: {
        name: 'asc',
      },
    });

    return {
      message: 'Eligible branch stylists retrieved successfully',
      data: stylists,
    };
  }

  async createSession(reqUser: any, dto: CreateSessionDto) {
    const { branchId, branch } = await this.resolveBranchContext(reqUser);
    // A customer picked from the suggestions: their saved name and number are used, so nothing typed or shown on the
    // screen can differ from what is saved.
    const picked = dto.customerId ? await this.prisma.customer.findUnique({ where: { id: dto.customerId } }) : null;
    if (dto.customerId && !picked) {
      throw new BadRequestException('That customer could not be found. Please type the number instead.');
    }
    const normalizedPhone = picked ? picked.phone : this.normalizePhone(dto.customerMobile);
    const customerName = picked ? picked.name : dto.customerName;

    // These lookups don't depend on each other, so run them together (each one is a round-trip
    // to the database, which is what made starting a session feel slow).
    const [existingCustomer, existingActiveSession, stylistUser, pricing] =
      await Promise.all([
        picked ??
          (normalizedPhone ? this.prisma.customer.findUnique({ where: { phone: normalizedPhone } }) : null),
        // Prevent a duplicate active session for the same registered customer in the branch.
        normalizedPhone
          ? this.prisma.session.findFirst({
              where: {
                branchId,
                customerMobile: normalizedPhone,
                status: SessionStatus.ACTIVE,
              },
              include: {
                branch: { select: { id: true, name: true, code: true } },
                stylist: { select: { id: true, name: true } },
                customer: true,
                services: true,
                products: true,
              },
            })
          : null,
        dto.stylistId
          ? this.prisma.user.findUnique({
              where: { id: dto.stylistId },
              include: { role: true },
            })
          : null,
        dto.serviceIds?.length
          ? this.prisma.branchServicePricing.findMany({
              where: {
                id: { in: dto.serviceIds },
                branchId,
                isActive: true,
                service: { isActive: true },
              },
              include: { service: true },
            })
          : [],
      ]);

    if (existingActiveSession) {
      return {
        message: 'Active session already exists for this customer',
        // The caller did not start a new session: it is the one the customer already had, so it must not be
        // thrown away when a quick bill is cancelled.
        reused: true,
        session: this.formatSessionOutput(existingActiveSession),
      };
    }

    // Validate optional stylistId if provided during session creation
    let stylist: { id: string; name: string } | null = null;
    if (dto.stylistId) {
      if (
        !stylistUser ||
        !stylistUser.isActive ||
        stylistUser.branchId !== branchId ||
        !['STYLIST', 'MANAGER'].includes(stylistUser.role?.name || '')
      ) {
        throw new BadRequestException(
          'Selected stylist is invalid, inactive, or does not belong to your branch.',
        );
      }
      stylist = { id: stylistUser.id, name: stylistUser.name };
    }

    // Services picked at check-in must be live items on this branch's menu.
    let preselected: { servicePricingId: string; serviceName: string; price: number }[] = [];
    if (dto.serviceIds?.length) {
      if (pricing.length !== dto.serviceIds.length) {
        throw new BadRequestException(
          'One or more selected services are invalid, inactive, or not on your branch menu.',
        );
      }
      preselected = dto.serviceIds.map((id) => {
        const p = pricing.find((x) => x.id === id)!;
        return { servicePricingId: p.id, serviceName: p.service.name, price: p.price };
      });
    }

    // Find or create the customer (loyalty is tracked by phone).
    let customer = existingCustomer;
    if (normalizedPhone) {
      if (customer) {
        if (customer.name !== customerName) {
          customer = await this.prisma.customer.update({
            where: { id: customer.id },
            data: { name: customerName },
          });
        }
      } else {
        try {
          customer = await this.prisma.customer.create({
            data: {
              name: customerName,
              phone: normalizedPhone,
              qualifyingCompletedSessionsCount: 0,
              rewardEarned: false,
            },
          });
        } catch (e) {
          // Two branches checked this new customer in at the same moment; the other one created them first.
          if ((e as { code?: string }).code !== 'P2002') throw e;
          customer = await this.prisma.customer.findUnique({ where: { phone: normalizedPhone } });
        }
      }
    }

    const created = await this.prisma.session.create({
      data: {
        branchId,
        stylistId: stylist?.id ?? null,
        customerId: customer?.id ?? null,
        customerName,
        customerMobile: normalizedPhone,
        status: SessionStatus.ACTIVE,
        // startNow begins the service timer in the same request (saves a second round-trip).
        ...(dto.startNow ? { startedAt: new Date() } : {}),
        ...(preselected.length ? { services: { create: preselected } } : {}),
      },
      include: { services: true },
    });

    // Everything else in the response is already in hand, so no extra relation queries.
    return {
      message: 'Customer session created successfully',
      session: this.formatSessionOutput({
        ...created,
        branch,
        stylist,
        customer,
        products: [],
      }),
    };
  }

  async assignStylist(reqUser: any, sessionId: string, dto: AssignStylistDto) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      throw new NotFoundException('Session not found.');
    }

    if (session.branchId !== branchId) {
      throw new ForbiddenException(
        'Access denied: Cannot modify sessions belonging to another branch.',
      );
    }

    if (session.status !== SessionStatus.ACTIVE) {
      throw new BadRequestException('Cannot assign stylist to an inactive or completed session.');
    }

    // Validate target stylist
    const stylistUser = await this.prisma.user.findUnique({
      where: { id: dto.stylistId },
      include: { role: true },
    });

    if (
      !stylistUser ||
      !stylistUser.isActive ||
      stylistUser.branchId !== branchId ||
      !['STYLIST', 'MANAGER'].includes(stylistUser.role?.name || '')
    ) {
      throw new BadRequestException(
        'Selected stylist is invalid, inactive, or does not belong to your branch.',
      );
    }

    const updatedSession = await this.prisma.session.update({
      where: { id: sessionId },
      data: { stylistId: stylistUser.id },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        stylist: { select: { id: true, name: true } },
        customer: true,
        services: true,
        products: true,
      },
    });

    return {
      message: 'Stylist assigned to session successfully',
      session: this.formatSessionOutput(updatedSession),
    };
  }

  async startService(reqUser: any, sessionId: string) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      throw new NotFoundException('Session not found.');
    }

    if (session.branchId !== branchId) {
      throw new ForbiddenException(
        'Access denied: Cannot modify sessions belonging to another branch.',
      );
    }

    if (session.status !== SessionStatus.ACTIVE) {
      throw new BadRequestException('Cannot start service on a closed or inactive session.');
    }

    const updatedSession = await this.prisma.session.update({
      where: { id: sessionId },
      data: {
        startedAt: session.startedAt || new Date(),
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        stylist: { select: { id: true, name: true } },
        customer: true,
        services: true,
        products: true,
      },
    });

    return {
      message: 'Service started successfully',
      session: this.formatSessionOutput(updatedSession),
    };
  }

  async getActiveSessions(reqUser: any) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const activeSessions = await this.prisma.session.findMany({
      where: {
        branchId,
        status: SessionStatus.ACTIVE,
      },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        stylist: { select: { id: true, name: true } },
        customer: true,
        services: true,
        products: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return {
      data: activeSessions.map((s) => this.formatSessionOutput(s)),
    };
  }

  async getSessionById(reqUser: any, sessionId: string) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        stylist: { select: { id: true, name: true } },
        customer: true,
        services: true,
        products: true,
      },
    });

    if (!session) {
      throw new NotFoundException('Session not found.');
    }

    if (session.branchId !== branchId) {
      throw new ForbiddenException(
        'Access denied: Cannot view sessions belonging to another branch.',
      );
    }

    return this.formatSessionOutput(session);
  }

  /** The six columns that keep the service discount and the product discount apart. */
  private discountColumns(d: BillDiscount) {
    return {
      serviceDiscountType: d.services.type,
      serviceDiscountValue: d.services.value,
      serviceDiscountAmount: d.services.amount,
      productDiscountType: d.products.type,
      productDiscountValue: d.products.value,
      productDiscountAmount: d.products.amount,
    };
  }

  /** The screen's total must be the total saved: a changed price, discount or GST rate in between is refused. */
  private checkExpectedTotal(expected: number | undefined, actual: number) {
    if (expected === undefined || Math.abs(expected - actual) < 0.005) return;
    throw new ConflictException(
      `The bill now comes to ₹${actual.toFixed(2)} (prices, discount or GST were updated). Please check the bill and confirm again.`,
    );
  }

  /** Validates the bill lines against branch pricing and computes all totals. */
  private async computeBilling(branchId: string, dto: CloseSessionDto, freeVisit = false, terms: GstTerms | null = null) {
    const hasServices = dto.services && dto.services.length > 0;
    const hasCustomServices = dto.customServices && dto.customServices.length > 0;
    const hasProducts = dto.productSales && dto.productSales.length > 0;

    if (!hasServices && !hasCustomServices && !hasProducts) {
      throw new BadRequestException(
        'At least one menu service, custom service, or product sale must be provided to close and bill the session.',
      );
    }

    // Process menu services
    const menuServiceItems: Array<{
      servicePricingId: string;
      serviceName: string;
      price: number;
      isCustom: boolean;
      /** Which service it is (not the branch's price row), to know whether its price includes GST. */
      serviceId: string;
    }> = [];

    if (hasServices && dto.services) {
      const pricingIds = dto.services.map((s) => s.servicePricingId);
      const uniquePricingIds = Array.from(new Set(pricingIds));

      const pricingRecords = await this.prisma.branchServicePricing.findMany({
        where: {
          id: { in: uniquePricingIds },
          branchId,
          isActive: true,
          service: { isActive: true },
        },
        include: { service: true },
      });

      if (pricingRecords.length !== uniquePricingIds.length) {
        throw new BadRequestException(
          'One or more selected menu services are invalid, inactive, or do not belong to your branch.',
        );
      }

      const pricingMap = new Map(pricingRecords.map((p) => [p.id, p]));

      for (const item of dto.services) {
        const record = pricingMap.get(item.servicePricingId);
        if (!record) {
          throw new BadRequestException(
            `Service pricing record ${item.servicePricingId} not found or invalid.`,
          );
        }
        menuServiceItems.push({
          servicePricingId: record.id,
          serviceName: record.service.name,
          price: record.price,
          isCustom: false,
          serviceId: record.serviceId,
        });
      }
    }

    // The customer's free visit: their cheapest haircut is on the house. Applied here, so billing and
    // every later manager edit give the same answer.
    if (freeVisit) {
      const free = freeHaircutIndex(menuServiceItems.map((i) => ({ name: i.serviceName, price: i.price })));
      if (free >= 0) menuServiceItems[free] = { ...menuServiceItems[free], price: 0 };
    }

    // Process custom services
    const customServiceItems: Array<{
      servicePricingId?: string;
      serviceName: string;
      price: number;
      isCustom: boolean;
    }> = [];

    if (hasCustomServices && dto.customServices) {
      for (const item of dto.customServices) {
        if (item.price < 0) {
          throw new BadRequestException('Custom service price must be non-negative.');
        }
        customServiceItems.push({
          serviceName: item.name,
          price: item.price,
          isCustom: true,
        });
      }
    }

    // Process product sales
    const productItems: Array<{
      productName: string;
      price: number;
      paymentMode: PaymentMode;
    }> = [];

    if (hasProducts && dto.productSales) {
      for (const item of dto.productSales) {
        if (item.price < 0) {
          throw new BadRequestException('Product price must be non-negative.');
        }
        productItems.push({
          productName: item.productName,
          price: item.price,
          paymentMode: item.paymentMode || PaymentMode.CASH,
        });
      }
    }

    // Compute pre-discount subtotal
    const servicesSubtotal = [...menuServiceItems, ...customServiceItems].reduce(
      (sum, item) => sum + item.price,
      0,
    );
    const productsSubtotal = productItems.reduce(
      (sum, item) => sum + item.price,
      0,
    );
    const preDiscountSubtotal = this.round2(servicesSubtotal + productsSubtotal);

    // Discount: a separate one on the services and on the products (what the billing screen sends), or one
    // whole-bill discount from older screens, split between the two in proportion.
    const servicesSub = this.round2(servicesSubtotal);
    const productsSub = this.round2(productsSubtotal);
    const discount =
      dto.serviceDiscount || dto.productDiscount
        ? billDiscount({ services: dto.serviceDiscount, products: dto.productDiscount }, servicesSub, productsSub)
        : wholeBillDiscount(dto.discountType || DiscountType.NONE, dto.discountValue ?? 0, servicesSub, productsSub);
    const discountType = discount.summary.type;
    const discountValue = discount.summary.value;
    const discountAmount = discount.total;

    const tipAmount = this.round2(dto.tipAmount ?? 0);
    const afterDiscountSubtotal = this.round2(preDiscountSubtotal - discountAmount);
    // GST is worked from the services and the products after their own discounts. The tip is the customer's
    // gift, not part of the price, so it carries no GST.
    // Each service has its own GST mode: price includes GST, GST on top, or no GST. The services discount is shared
    // between the three kinds in proportion, to the paisa. Services with no GST are charged as they are and never
    // count as taxable value.
    let gst: BillGst | null = null;
    if (terms) {
      const all = [...menuServiceItems, ...customServiceItems] as Array<{ serviceId?: string; price: number }>;
      const gross = { inclusive: 0, exclusive: 0, exempt: 0 };
      for (const item of all) {
        const mode = modeOfService(terms.serviceModes, item.serviceId);
        if (mode === 'INCLUDED_IN_PRICE') gross.inclusive += item.price;
        else if (mode === 'NO_GST') gross.exempt += item.price;
        else gross.exclusive += item.price;
      }
      const nets = serviceBuckets(
        { inclusive: this.round2(gross.inclusive), exclusive: this.round2(gross.exclusive), exempt: this.round2(gross.exempt) },
        discount.services.amount,
      );
      gst = billGst(terms, {
        servicesInclusive: nets.inclusive,
        servicesExclusive: nets.exclusive,
        servicesExempt: nets.exempt,
        products: this.round2(productsSub - discount.products.amount),
      });
    }
    const totalAmount = this.round2((gst ? gst.payable : afterDiscountSubtotal) + tipAmount);

    return {
      menuServiceItems,
      customServiceItems,
      productItems,
      preDiscountSubtotal,
      discountType,
      discountValue,
      discountAmount,
      discountParts: discount,
      tipAmount,
      totalAmount,
      gst,
      gstTerms: terms,
    };
  }

  async closeSession(reqUser: any, sessionId: string, dto: CloseSessionDto) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        branch: { select: { id: true, name: true, code: true } },
        stylist: { select: { id: true, name: true } },
        customer: true,
        services: true,
        products: true,
      },
    });

    if (!session) {
      throw new NotFoundException('Session not found.');
    }

    if (session.branchId !== branchId) {
      throw new ForbiddenException(
        'Access denied: Cannot close sessions belonging to another branch.',
      );
    }

    // Idempotency: Return existing completed session if already closed
    if (session.status === SessionStatus.COMPLETED) {
      return {
        message: 'Session is already closed and billed',
        session: this.formatSessionOutput(session),
      };
    }

    if (session.status !== SessionStatus.ACTIVE) {
      throw new BadRequestException('Session is inactive or cancelled.');
    }

    // A bill is made, then saved in one transaction that first claims the session. If two requests close the
    // same bill at once (a double tap, a retry on a bad connection) only one wins; the other gets the finished
    // bill back. The customer's visit count is bumped atomically inside that transaction, so bills closed at
    // different branches at the same moment can't overwrite each other's count. The free-haircut visit is
    // decided from the count at that moment; if it turns out different from the first guess, bill again.
    const billingContact = this.normalizePhone(dto.whatsappTo);
    let freeVisit = !!session.customer && isFreeVisitNext(session.customer.qualifyingCompletedSessionsCount);

    const terms = await this.currentGst(branchId);
    // This branch's own invoice series starts with its own letters (made once, from the branch name).
    const invoicePrefix = terms ? await this.invoicePrefixFor(branchId) : null;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const {
        menuServiceItems,
        customServiceItems,
        productItems,
        preDiscountSubtotal,
        discountType,
        discountValue,
        discountAmount,
        discountParts,
        tipAmount,
        totalAmount,
        gst,
      } = await this.computeBilling(branchId, dto, freeVisit, terms);
      this.checkExpectedTotal(dto.expectedTotal, totalAmount);

      const closedAt = new Date();
      const startedAt = session.startedAt || session.createdAt;

      try {
        const closedSession = await this.prisma.$transaction(async (tx) => {
          // 1. Claim the session: only an ACTIVE one can be closed, and only once.
          const claimed = await tx.session.updateMany({
            where: { id: sessionId, status: SessionStatus.ACTIVE },
            data: {
              status: SessionStatus.COMPLETED,
              subtotal: preDiscountSubtotal,
              discountType,
              discountValue,
              discountAmount,
              ...this.discountColumns(discountParts),
              ...this.gstColumns(gst, terms),
              tipAmount,
              totalAmount,
              paymentMode: dto.paymentMode,
              startedAt,
              closedAt,
              isLoyaltyCounted: true,
              isFreeVisit: freeVisit,
              // A number typed in at billing (walk-ins, product-only sales) is kept on the bill so the
              // WhatsApp message has somewhere to go; a number saved at check-in always wins.
              ...(billingContact && !session.customerMobile ? { customerMobile: billingContact } : {}),
            },
          });
          if (claimed.count !== 1) throw new AlreadyClosed();

          // 2. Loyalty: count this visit atomically and see which visit it was.
          if (session.customerId && !session.isLoyaltyCounted) {
            const counted = await tx.customer.update({
              where: { id: session.customerId },
              data: { qualifyingCompletedSessionsCount: { increment: 1 } },
            });
            const prior = counted.qualifyingCompletedSessionsCount - 1;
            const actuallyFree = isFreeVisitNext(prior);
            if (actuallyFree !== freeVisit) throw new FreeVisitChanged(actuallyFree); // rolls everything back
            if (counted.qualifyingCompletedSessionsCount % 6 === 0) {
              await tx.customer.update({ where: { id: session.customerId }, data: { rewardEarned: true } });
            }
          }

          // 3. Line items (replacing any services pre-selected at check-in)
          await tx.sessionService.deleteMany({ where: { sessionId } });
          const allServices = [...menuServiceItems, ...customServiceItems];
          if (allServices.length > 0) {
            await tx.sessionService.createMany({
              data: allServices.map((item) => ({
                sessionId,
                servicePricingId: item.servicePricingId || null,
                serviceName: item.serviceName,
                price: item.price,
                isCustom: item.isCustom,
              })),
            });
          }
          if (productItems.length > 0) {
            await tx.sessionProduct.createMany({
              data: productItems.map((item) => ({
                sessionId,
                productName: item.productName,
                price: item.price,
                paymentMode: item.paymentMode,
              })),
            });
          }

          // 4. The invoice number, taken last so the counter row is locked for as short a time as possible. It
          // belongs to this transaction: if anything above fails and rolls back, the number is not used up.
          if (terms) {
            const fy = financialYear(closedAt);
            const counter = await tx.branchInvoiceCounter.upsert({
              where: { branchId_fy: { branchId, fy } },
              create: { branchId, fy, last: 1 },
              update: { last: { increment: 1 } },
            });
            await tx.session.update({
              where: { id: sessionId },
              data: { invoiceNumber: makeInvoiceNumber(invoicePrefix as string, fy, counter.last) },
            });
          }

          return tx.session.findUnique({
            where: { id: sessionId },
            include: {
              branch: { select: { id: true, name: true, code: true } },
              stylist: { select: { id: true, name: true } },
              customer: true,
              services: true,
              products: true,
            },
          });
        });

        // The WhatsApp bill is queued after the response data is ready and never holds billing up.
        void this.whatsapp?.sendBill(sessionId);

        return {
          message: 'Session closed and billed successfully',
          session: this.formatSessionOutput(closedSession),
        };
      } catch (e) {
        if (e instanceof FreeVisitChanged) {
          freeVisit = e.free;
          continue;
        }
        if (e instanceof AlreadyClosed) {
          const done = await this.prisma.session.findUnique({
            where: { id: sessionId },
            include: {
              branch: { select: { id: true, name: true, code: true } },
              stylist: { select: { id: true, name: true } },
              customer: true,
              services: true,
              products: true,
            },
          });
          if (done?.status === SessionStatus.COMPLETED) {
            return { message: 'Session is already closed and billed', session: this.formatSessionOutput(done) };
          }
          throw new BadRequestException('Session is inactive or cancelled.');
        }
        throw e;
      }
    }
    throw new BadRequestException('The bill changed while it was being saved. Please try again.');
  }

  /** Manager correction of an already billed session. Replaces line items and totals. */
  async editSession(reqUser: any, sessionId: string, dto: CloseSessionDto) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });
    if (!session) throw new NotFoundException('Session not found.');
    if (session.branchId !== branchId) {
      throw new ForbiddenException(
        'Access denied: Cannot modify sessions belonging to another branch.',
      );
    }
    if (session.status !== SessionStatus.COMPLETED) {
      throw new BadRequestException('Only billed sessions can be edited.');
    }

    const billing = await this.computeBilling(branchId, dto, session.isFreeVisit, this.billTerms(session));
    this.checkExpectedTotal(dto.expectedTotal, billing.totalAmount);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.sessionService.deleteMany({ where: { sessionId } });
      await tx.sessionProduct.deleteMany({ where: { sessionId } });

      const allServices = [
        ...billing.menuServiceItems,
        ...billing.customServiceItems,
      ];
      if (allServices.length > 0) {
        await tx.sessionService.createMany({
          data: allServices.map((item) => ({
            sessionId,
            servicePricingId: item.servicePricingId || null,
            serviceName: item.serviceName,
            price: item.price,
            isCustom: item.isCustom,
          })),
        });
      }
      if (billing.productItems.length > 0) {
        await tx.sessionProduct.createMany({
          data: billing.productItems.map((item) => ({
            sessionId,
            productName: item.productName,
            price: item.price,
            paymentMode: item.paymentMode,
          })),
        });
      }

      await tx.session.update({
        where: { id: sessionId },
        data: {
          subtotal: billing.preDiscountSubtotal,
          discountType: billing.discountType,
          discountValue: billing.discountValue,
          discountAmount: billing.discountAmount,
          ...this.discountColumns(billing.discountParts),
          // An issued invoice keeps its number, GSTIN and rates; only its amounts follow the correction.
          ...(billing.gstTerms ? this.gstColumns(billing.gst, billing.gstTerms) : {}),
          tipAmount: billing.tipAmount,
          totalAmount: billing.totalAmount,
          paymentMode: dto.paymentMode,
          isEdited: true,
          editedAt: new Date(),
        },
      });

      return tx.session.findUnique({
        where: { id: sessionId },
        include: {
          branch: { select: { id: true, name: true, code: true } },
          stylist: { select: { id: true, name: true } },
          customer: true,
          services: true,
          products: true,
        },
      });
    });

    return {
      message: 'Session updated successfully',
      session: this.formatSessionOutput(updated),
    };
  }

  /**
   * Throws away a bill that was started and then cancelled before it was billed. Nothing is kept: no session, no
   * line items. Only an open session of the caller's own branch that is not billed, has not counted towards
   * loyalty and was started within the last hour, so a real customer's session can't be removed by mistake.
   * (A billed session is voided with cancelSession instead, which keeps it for the audit trail.)
   */
  async discardSession(reqUser: any, sessionId: string) {
    const { branchId } = await this.resolveBranchContext(reqUser);
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } });
    if (!session) return { message: 'Nothing to discard.' }; // already gone
    if (session.branchId !== branchId) {
      throw new ForbiddenException('Access denied: Cannot modify sessions belonging to another branch.');
    }
    const fresh = Date.now() - new Date(session.createdAt).getTime() < 60 * 60 * 1000;
    if (session.status !== SessionStatus.ACTIVE || session.isLoyaltyCounted || !fresh) {
      throw new BadRequestException('Only a bill that was just started and not billed can be discarded.');
    }
    const removed = await this.prisma.session.deleteMany({
      where: { id: sessionId, status: SessionStatus.ACTIVE, isLoyaltyCounted: false },
    });
    // A customer that was added only for this bill (no other visit) goes too, so nothing about the cancelled
    // bill is left behind. A returning customer has other sessions (or visits counted) and stays.
    if (removed.count > 0 && session.customerId) {
      await this.prisma.customer.deleteMany({ where: { id: session.customerId, qualifyingCompletedSessionsCount: 0, sessions: { none: {} } } });
    }
    return { message: 'Bill discarded.' };
  }

  /** Voids a session (kept for audit as CANCELLED) and rolls back its loyalty credit. */
  async cancelSession(reqUser: any, sessionId: string) {
    const { branchId } = await this.resolveBranchContext(reqUser);

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });
    if (!session) throw new NotFoundException('Session not found.');
    if (session.branchId !== branchId) {
      throw new ForbiddenException(
        'Access denied: Cannot modify sessions belonging to another branch.',
      );
    }
    if (session.status === SessionStatus.CANCELLED) {
      return { message: 'Session already deleted' };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: sessionId },
        data: { status: SessionStatus.CANCELLED, isLoyaltyCounted: false },
      });

      if (session.isLoyaltyCounted && session.customerId) {
        const customer = await tx.customer.findUnique({
          where: { id: session.customerId },
        });
        if (customer) {
          const count = Math.max(0, customer.qualifyingCompletedSessionsCount - 1);
          await tx.customer.update({
            where: { id: customer.id },
            data: {
              qualifyingCompletedSessionsCount: count,
              rewardEarned: count > 0 && count % 6 === 0,
            },
          });
        }
      }
    });

    return { message: 'Session deleted successfully' };
  }
}
