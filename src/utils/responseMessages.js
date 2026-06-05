// Arabic localization for the user-facing labels used by Shipment View and
// scanner-result responses. Only contains keys that surface as `label` values
// in those payloads plus the top-level success/validation messages those
// endpoints emit; any unmapped key safely falls back to the English string.
const arMessages = {
  'success.shipment_fetched': 'تم جلب الشحنة بنجاح',
  'success.shipments_logistics_workspace_fetched': 'تم جلب مساحة عمل الخدمات اللوجستية بنجاح',
  'validation.shipment_logistics_workspace_not_eligible':
    'لا يمكنك عرض مساحة عمل الخدمات اللوجستية',
  'validation.shipment_logistics_workspace_role_invalid':
    'لا يمكن لهذا الدور في الحساب عرض مساحة عمل الخدمات اللوجستية',
  'success.shipments_customer_workspace_fetched': 'تم جلب مساحة عمل العميل بنجاح',
  'validation.shipment_customer_workspace_not_eligible': 'لا يمكنك عرض مساحة عمل العميل',
  'validation.shipment_customer_workspace_role_invalid':
    'لا يمكن لهذا الدور في الحساب عرض مساحة عمل العميل',
  'validation.shipment_customer_workspace_bucket_invalid': 'تصنيف مساحة العمل غير صالح',
  'validation.shipment_customer_workspace_mode_invalid': 'الوضع غير صالح',
  'shipment.customer_workspace.mode.private_fleet': 'أسطول خاص',
  'shipment.customer_workspace.mode.carrier': 'شركة شحن',
  'shipment.customer_workspace.holder.at_facility': 'في منشأة',
  'validation.shipment_not_found': 'لم يتم العثور على الشحنة',

  'shipment.view.restriction_message': 'بعض التفاصيل محدودة بناءً على صلاحياتك.',
  'shipment.read_only.completed': 'هذه الشحنة مكتملة.',
  'shipment.read_only.not_involved':
    'يمكنك عرض تفاصيل التتبع، لكن هذه الشحنة تتم إدارتها من قبل حساب آخر.',
  'shipment.read_only.not_your_turn': 'لا يلزم أي إجراء من حسابك حالياً.',
  'shipment.read_only.wrong_location': 'هذه الشحنة مرتبطة بحسابك، لكن ليس بهذا الموقع.',

  // Backend-owned account-type labels (customer | logistics | operator)
  // emitted as DisplayValues by the account/membership payloads
  // (Translation Ownership Law 2/3) — clients render verbatim.
  'account_type.customer': 'عميل',
  'account_type.logistics': 'لوجستي',
  'account_type.operator': 'مشغّل',
  'account_type.unavailable': 'نوع الحساب غير متاح',

  // Backend-owned member-role labels (admin | operations | driver) emitted
  // as DisplayValues by the member/membership payloads (Translation
  // Ownership Law 2/3) — clients render verbatim, never title-case the enum.
  'role.admin': 'مدير',
  'role.operations': 'العمليات',
  'role.driver': 'سائق',
  'role.unavailable': 'الدور غير متاح',

  'shipment.status.unavailable': 'حالة الشحنة غير متاحة',
  'shipment.status.created': 'تم إنشاء الشحنة',
  'shipment.status.awaiting_pickup': 'بانتظار الاستلام',
  'shipment.status.ready_for_collection': 'جاهز للاستلام',
  'shipment.status.in_transit': 'قيد النقل',
  'shipment.status.out_for_delivery': 'في طريقه للتسليم',
  'shipment.status.delivery_failed': 'فشل التسليم',
  'shipment.status.delivered': 'تم التسليم',
  'shipment.status.returning': 'قيد الإرجاع',
  'shipment.status.returned': 'تم الإرجاع',
  'shipment.status.cancelled': 'ملغاة',

  'shipment.holder.account': 'حساب',
  'shipment.holder.driver': 'سائق',
  'shipment.holder.location': 'موقع',
  'shipment.holder.partner': 'شريك',
  'shipment.holder.sender': 'المرسل',
  'shipment.holder.recipient': 'المستلم',

  'shipment.handover_method.request_pickup': 'طلب استلام',
  'shipment.handover_method.drop_off': 'تسليم في الموقع',

  'shipment.delivery_type.to_address': 'إلى العنوان',
  'shipment.delivery_type.collection_location': 'موقع الاستلام',

  // Driver self-pickup descriptor labels emitted by both detail
  // `next_action` and the scanner action envelope. Backend-owned
  // (Translation Ownership Law 2) — clients render verbatim.
  'shipment.action.driver_pickup_for_delivery': 'استلام للتوصيل',
  'shipment.action.driver_pickup_for_dropoff': 'استلام للتسليم',
  'shipment.action.confirm_delivery': 'تأكيد التسليم',
  'shipment.action.confirm_pickup': 'تأكيد الاستلام',
  'shipment.action.record_pickup': 'تسجيل الاستلام',
  'shipment.action.input.picked_up_by': 'تم الاستلام بواسطة',
  'shipment.action.confirm_receipt': 'تأكيد الاستلام',
  'shipment.action.report_delivered': 'الإبلاغ عن التسليم',
  'shipment.action.report_collected': 'الإبلاغ عن الاستلام',
  'shipment.action.report_handover': 'الإبلاغ عن التسليم للشريك',
  'shipment.action.confirm_handover': 'تأكيد التسليم للشريك',
  'shipment.action.dispatch_to_driver': 'إرسال إلى السائق',
  'shipment.action.input.dispatch_to': 'إرسال إلى',
  'shipment.action.transfer_to_location': 'نقل إلى الموقع',
  'shipment.action.drop_at_location': 'تسليم في الموقع',
  'shipment.action.confirm_collection': 'تأكيد الاستلام من المستلم',
  'shipment.action.take_custody_delivery': 'استلام مهمة التسليم',
  'shipment.action.take_custody_dropoff': 'استلام مهمة التسليم للموقع',
  'shipment.action.take_custody_handover': 'استلام مهمة التسليم للجهة التالية',
  'shipment.action.accept_last_mile_handoff': 'قبول التسليم النهائي',

  // Driver workspace task labels and disabled reasons. Backend-owned
  // (Translation Ownership Law 2) — clients render verbatim.
  'shipment.workspace.task.deliver': 'تسليم',
  'shipment.workspace.task.drop_off': 'تسليم في الموقع',
  'shipment.workspace.disabled.run_required_to_confirm': 'يجب بدء جولة التسليم لتأكيد التسليم',
  'shipment.workspace.disabled.run_required_to_drop_off': 'يجب بدء جولة التسليم للتسليم في الموقع',
  'shipment.workspace.disabled.delivery_not_started': 'لم تبدأ عملية التسليم لهذه الشحنة بعد',
  'shipment.workspace.bucket.incoming': 'وارد',
  'shipment.workspace.bucket.at_facility': 'في المنشأة',
  'shipment.workspace.bucket.on_route': 'في الطريق',
  'shipment.workspace.bucket.last_mile': 'الميل الأخير',
  'shipment.workspace.bucket.completed': 'مكتمل',
  'shipment.workspace.state.ready_to_receive': 'جاهز للاستلام',
  'shipment.workspace.state.on_the_way': 'في الطريق',
  'shipment.workspace.state.waiting_upstream': 'بانتظار مرحلة سابقة',
  'shipment.workspace.state.at_facility': 'في المنشأة',
  'shipment.workspace.state.on_route': 'في الطريق',
  'shipment.workspace.state.out_for_delivery': 'خرج للتسليم',
  'shipment.workspace.state.ready_for_collection': 'جاهز للاستلام من الموقع',
  'shipment.workspace.state.completed': 'مكتمل',
  'shipment.workspace.attention.receipt_pending': 'استلام معلّق',

  'shipment.timeline.created': 'تم إنشاء الشحنة',
  'shipment.timeline.picked_up': 'تم الاستلام',
  'shipment.timeline.handed_to_shipping_partner': 'تم التسليم إلى شركة الشحن',
  'shipment.timeline.heading_to_destination_city': 'في الطريق إلى مدينة الوجهة',
  'shipment.timeline.arrived_at_destination_city': 'وصلت إلى مدينة الوجهة',
  'shipment.timeline.out_for_delivery': 'في طريقه للتسليم',
  'shipment.timeline.ready_for_collection': 'جاهزة للاستلام',
  'shipment.timeline.delivered': 'تم التسليم',
  'shipment.timeline.collected': 'تم الاستلام من المستلم',
  'shipment.timeline.receipt.confirmed': 'تم تأكيد الاستلام',
  'shipment.timeline.receipt.inferred': 'استلام مُستنتَج',
  'shipment.timeline.inferred_from.driver_action': 'مُستنتَج من إجراء السائق',

  'shipment.delivery_requirement.cod_required': 'الدفع عند الاستلام مطلوب',
  'shipment.city.origin_unavailable': 'المدينة الأصلية غير متاحة',
  'shipment.city.destination_unavailable': 'مدينة الوجهة غير متاحة',

  // Backend-owned generic package-count noun, used when a shipment's
  // package_type cannot be resolved (missing or incomplete data) and
  // the detail-view falls back to a count-only summary.
  'shipment.package_summary.generic_singular': 'طرد',
  'shipment.package_summary.generic_plural': 'طرود',

  // Disabled `confirm_delivery` reason copy. The same keys back the
  // `performConfirmDeliveryAction` orchestrator's
  // `_run_required` / `_run_expired` errors, so the disabled
  // descriptor copy and the POST-rejection copy share one Arabic
  // entry per key (Translation Ownership Law 2).
  'validation.shipment_confirm_delivery_run_required': 'يجب بدء جولة التوصيل لتأكيد التسليم',
  'validation.shipment_confirm_delivery_run_expired':
    'انتهت صلاحية جولة التوصيل؛ ابدأ جولة جديدة قبل تأكيد التسليم',

  // Backend-owned readable copy for the driver-only
  // `POST /shipments/actions/start-delivery-run` endpoint
  // (Translation Ownership Law 2). Clients render verbatim.
  'validation.shipment_start_delivery_run_role_invalid': 'يمكن للسائقين فقط بدء جولة التوصيل',
  'validation.shipment_start_delivery_run_not_eligible': 'لست مؤهلاً لبدء جولة توصيل لهذا الحساب',
  'validation.shipment_start_delivery_run_no_eligible_shipments':
    'لا توجد شحنات مؤهلة في حوزتك ضمن هذا الحساب حالياً',
  'success.shipment_delivery_run_started': 'تم بدء جولة التوصيل بنجاح',

  // Recipient collection-location validation — backend-owned copy.
  // Clients render verbatim (Translation Ownership Law 2).
  'validation.shipment_collection_location_required':
    'يجب تحديد وجهة استلام واحدة لشحنات الاستلام: collection_location_id أو collection_partner_id',
  'validation.shipment_collection_location_not_found': 'لم يتم العثور على موقع الاستلام',
  'validation.shipment_collection_location_account_mismatch':
    'موقع الاستلام لا يخص حساب التوجيه المختار',
  'validation.shipment_collection_location_inactive': 'موقع الاستلام غير مفعّل',
  'validation.shipment_collection_location_city_mismatch':
    'يجب أن تطابق مدينة موقع الاستلام مدينة الوجهة',
  'validation.shipment_collection_location_local_partner_forbidden':
    'لا يمكن استخدام collection_location_id مع شريك خارجي دون مسار خدمة مُجمَّع',
  'validation.shipment_collection_target_ambiguous':
    'حدّد وجهة استلام واحدة فقط: collection_location_id أو collection_partner_id وليس كليهما',
  'validation.shipment_collection_target_forbidden_for_to_address':
    'لا يجوز تحديد وجهة استلام لشحنات التوصيل إلى العنوان',
  'validation.shipment_collection_partner_not_found': 'لم يتم العثور على شريك الاستلام',
  'validation.shipment_collection_partner_inactive': 'شريك الاستلام غير مفعّل',
  'validation.shipment_collection_partner_deleted': 'تم حذف شريك الاستلام',
  'validation.shipment_collection_partner_linked_forbidden':
    'يجب أن يكون شريك الاستلام شريكاً خارجياً وليس شريكاً مرتبطاً بحساب داخل المنصة',
  'validation.shipment_collection_partner_not_route_target':
    'يجب أن يكون شريك الاستلام هو وجهة الشريك الخارجي النهائية لمسار الشحنة',

  // Service-route setup and availability — backend-owned validation
  // copy. Clients render verbatim (Translation Ownership Law 2).
  'validation.service_route_not_found': 'لم يتم العثور على مسار الخدمة',
  'validation.service_route_id_invalid': 'معرف مسار الخدمة غير صحيح',
  'validation.service_route_payload_invalid': 'حمولة مسار الخدمة غير صحيحة',
  'validation.service_route_update_payload_invalid': 'حمولة تحديث مسار الخدمة غير صحيحة',
  'validation.service_route_update_field_not_allowed':
    'حمولة تحديث مسار الخدمة تحتوي على حقول غير مدعومة',
  'validation.service_route_origin_location_id_invalid': 'معرف موقع الانطلاق غير صحيح',
  'validation.service_route_destination_city_id_invalid': 'معرف مدينة الوجهة غير صحيح',
  'validation.service_route_origin_location_not_found': 'لم يتم العثور على موقع الانطلاق',
  'validation.service_route_origin_location_inactive': 'موقع الانطلاق غير مفعّل',
  'validation.service_route_origin_location_not_logistics':
    'موقع الانطلاق يجب أن يكون مملوكاً من حساب لوجستي',
  'validation.service_route_destination_not_found': 'لم يتم العثور على وجهة المسار',
  'validation.service_route_destination_not_city': 'وجهة المسار يجب أن تكون مدينة',
  'validation.service_route_destination_inactive': 'وجهة المسار غير مفعّلة',
  'validation.service_route_template_empty': 'يجب أن يحتوي قالب المسار على محطة واحدة على الأقل',
  'validation.service_route_template_too_long': 'عدد محطات القالب يتجاوز الحد المسموح به',
  'validation.service_route_template_hop_invalid': 'محطة قالب المسار غير صحيحة',
  'validation.service_route_template_hop_index_invalid':
    'فهرس محطة القالب يجب أن يكون رقماً صحيحاً متسلسلاً يبدأ من الصفر',
  'validation.service_route_template_hop_type_invalid':
    'نوع محطة القالب يجب أن يكون account أو location أو partner',
  'validation.service_route_template_hop_account_id_invalid': 'معرف حساب محطة القالب غير صحيح',
  'validation.service_route_template_hop_location_id_invalid': 'معرف موقع محطة القالب غير صحيح',
  'validation.service_route_template_hop_partner_id_invalid': 'معرف شريك محطة القالب غير صحيح',
  'validation.service_route_template_hop_account_id_required': 'معرف الحساب مطلوب لهذه المحطة',
  'validation.service_route_template_hop_location_id_required': 'معرف الموقع مطلوب لمحطة الموقع',
  'validation.service_route_template_hop_partner_id_required': 'معرف الشريك مطلوب لمحطة الشريك',
  'validation.service_route_template_hop_extraneous_ref':
    'محطة القالب تحتوي على مراجع لا تتوافق مع نوعها',
  'validation.service_route_template_hop_unknown_field':
    'محطة القالب تحتوي على حقل غير مدعوم لهذا النوع',
  'validation.service_route_template_owner_account_duplicate':
    'لا يمكن لقالب المسار أن يحتوي على الحساب المالك كمحطة',
  'validation.service_route_template_hop_account_not_found': 'لم يتم العثور على حساب محطة القالب',
  'validation.service_route_template_hop_account_not_logistics':
    'حساب محطة القالب يجب أن يكون لوجستياً',
  'validation.service_route_template_hop_location_not_found': 'لم يتم العثور على موقع محطة القالب',
  'validation.service_route_template_hop_location_inactive': 'موقع محطة القالب غير مفعّل',
  'validation.service_route_template_hop_location_account_mismatch':
    'الموقع لا يخص الحساب المحدد لهذه المحطة',
  'validation.service_route_template_hop_location_destination_mismatch':
    'مدينة وجهة الموقع لا تطابق مدينة وجهة المسار',
  'validation.service_route_template_hop_partner_not_found': 'لم يتم العثور على شريك محطة القالب',
  'validation.service_route_template_hop_partner_inactive': 'شريك محطة القالب غير مفعّل أو محذوف',
  'validation.service_route_template_hop_partner_account_mismatch':
    'الشريك لا يخص الحساب المالك للمسار',
  'validation.service_route_template_hop_partner_linked_forbidden':
    'الشريك المرتبط بحساب لوجستي يجب أن يظهر كمحطة حساب وليس كمحطة شريك',
  'validation.service_route_template_hop_account_zero_branches_in_destination':
    'الحساب المختار للمحطة الأخيرة لا يملك أي موقع فعّال في مدينة وجهة المسار. أضف موقعاً في تلك المدينة قبل حفظ المسار',
  'validation.service_route_template_hop_account_requires_exact_branch':
    'الحساب المختار للمحطة الأخيرة يملك أكثر من موقع فعّال في مدينة وجهة المسار. اختر الموقع الدقيق وأرسل المحطة الأخيرة كمحطة موقع',
  'validation.partner_linked_phone_not_editable':
    'هذا الشريك مرتبط بحساب؛ لم يعد رقم هاتفه قابلاً للتعديل',
  'validation.partner_relink_forbidden':
    'الشريك مرتبط بالفعل بحساب؛ قم بإلغاء الربط قبل ربطه بحساب آخر',
  'validation.partner_link_service_route_conversion_conflict':
    'الربط سيؤدي إلى تعارض في قالب مسار الخدمة (الحساب المراد ربطه موجود مسبقاً كمالك للمسار أو كمحطة حساب أخرى في نفس القالب)',
  'validation.partner_link_service_route_conversion_zero_branches_in_destination':
    'لا يمكن إتمام الربط: الحساب المراد ربطه لا يملك أي موقع فعّال في مدينة وجهة أحد مسارات الخدمة المتأثرة. أضف موقعاً في تلك المدينة ثم أعد المحاولة',
  'validation.partner_link_service_route_conversion_requires_exact_branch':
    'لا يمكن إتمام الربط: الحساب المراد ربطه يملك أكثر من موقع فعّال في مدينة وجهة أحد مسارات الخدمة المتأثرة. عدّل القالب لاختيار الموقع المطلوب ثم أعد المحاولة',
  'validation.service_route_from_city_id_required': 'مدينة الانطلاق مطلوبة',
  'validation.service_route_to_city_id_required': 'مدينة الوجهة مطلوبة',
  'validation.service_route_duplicate_active': 'يوجد بالفعل مسار خدمة مطابق ومفعّل',
  'validation.service_route_duplicate_inactive':
    'يوجد بالفعل مسار خدمة مطابق لكنه غير مفعّل. أعد تفعيله بدلاً من إنشاء مسار جديد',
  'validation.shipment_service_route_required':
    'يجب اختيار مسار خدمة (service_route_id) للشحنات التي تستخدم الشبكة',
  'validation.shipment_service_route_id_invalid': 'معرف مسار الخدمة المرسل غير صحيح',
  'validation.shipment_service_route_not_found': 'لم يتم العثور على مسار الخدمة المختار',
  'validation.shipment_service_route_inactive': 'مسار الخدمة المختار غير مفعّل',
  'validation.shipment_service_route_origin_city_mismatch':
    'مدينة انطلاق مسار الخدمة لا تطابق مدينة المرسل',
  'validation.shipment_service_route_origin_location_mismatch':
    'موقع انطلاق مسار الخدمة لا يطابق موقع العضو الافتراضي',
  'validation.shipment_service_route_cross_account':
    'حسابات اللوجستيات يمكنها استخدام مسارات الخدمة الخاصة بها فقط',
  'validation.shipment_service_route_unsupported_template':
    'قالب مسار الخدمة يحتوي على محطات غير مدعومة في إنشاء الشحنات حاليًا',
  'validation.shipment_service_route_forbidden_for_private':
    'لا يمكن استخدام مسار الخدمة مع التوصيل الخاص',
  'success.service_route_created': 'تم إنشاء مسار الخدمة بنجاح',
  'success.service_routes_fetched': 'تم جلب مسارات الخدمة بنجاح',
  'success.service_route_fetched': 'تم جلب مسار الخدمة بنجاح',
  'success.service_route_updated': 'تم تحديث مسار الخدمة بنجاح',
  'success.service_route_deactivated': 'تم إلغاء تفعيل مسار الخدمة بنجاح',
  'success.service_route_availability_fetched': 'تم جلب مسارات الخدمة المتاحة بنجاح',

  // Backend-owned service-route list DisplayValues (handler type, the
  // official-partner badge, and active/inactive status) emitted by
  // GET /service-routes (Translation Ownership Law 3) — clients render
  // `.label` verbatim and use `key` only for branching/icons/tests.
  'service_route.handler_type.location': 'موقع',
  'service_route.handler_type.partner': 'شريك شحن',
  'service_route.official': 'شريك رسمي',
  'service_route.status.active': 'نشط',
  'service_route.status.inactive': 'غير نشط',
  'validation.otp_purpose_invalid': 'نوع طلب رمز التحقق غير صالح',
  'validation.otp_code_required': 'رمز التحقق مطلوب',
  'validation.refresh_token_required': 'رمز التحديث مطلوب',
  'auth.invalid_credentials': 'بيانات تسجيل الدخول غير صحيحة. يرجى التحقق من رقم الهاتف والرمز.',
  'auth.invalid_or_expired_token': 'انتهت صلاحية جلستك. يرجى تسجيل الدخول مرة أخرى.',
  'auth.user_not_found': 'انتهت صلاحية جلستك. يرجى تسجيل الدخول مرة أخرى.',
  'validation.account_id_invalid': 'معرف الحساب غير صالح',
  'auth.csrf_invalid': 'تعذّر التحقق من طلبك. يرجى إعادة تحميل الصفحة والمحاولة مجدداً.',
  'auth.too_many_attempts': 'عدد محاولات كبير. يرجى الانتظار ثم المحاولة مجدداً.',
  'auth.resend_cooldown': 'تم إرسال رمز بالفعل. يمكنك طلب رمز آخر بعد قليل.',
  'auth.temporarily_unavailable': 'خدمة المصادقة غير متاحة مؤقتاً. يرجى المحاولة بعد قليل.',
  'auth.unauthorized_logout': 'تعذّر تسجيل الخروج. يرجى تسجيل الدخول مرة أخرى ثم المحاولة مجدداً.',
  'account.user_already_member_of_account': 'المستخدم عضو بالفعل في هذا الحساب',
  'validation.user_email_already_in_use': 'البريد الإلكتروني مستخدم بالفعل لمستخدم آخر',
  'validation.user_phone_duplicate_conflict': 'رقم الهاتف قيد الاستخدام، يرجى المحاولة مرة أخرى',
  'validation.destination_already_exists': 'الوجهة بهذا الاسم موجودة بالفعل ضمن نفس الأصل',
  'validation.package_type_already_exists': 'نوع الطرد بهذا الاسم موجود بالفعل',
  'validation.package_type_key_already_exists': 'نوع الطرد بهذا المفتاح موجود بالفعل',
  'validation.package_type_key_required': 'مفتاح نوع الطرد مطلوب',
  'validation.package_type_key_invalid':
    'مفتاح نوع الطرد يجب أن يكون أحرفاً صغيرة بالإنجليزية وأرقاماً وشرطات سفلية، ويبدأ بحرف',
  'validation.package_type_name_plural_required': 'صيغة الجمع لاسم نوع الطرد مطلوبة',
  'validation.operator_settings_concurrent_upsert':
    'وصل تحديث آخر أولاً — يرجى إعادة تحميل إعدادات المشغل والمحاولة مرة أخرى',
  'validation.shipment_package_tracking_id_conflict':
    'تعارض في رقم تتبع الطرد أثناء إنشاء الشحنة، يرجى المحاولة مرة أخرى',
  'validation.shipment_package_index_conflict':
    'تعارض في فهرس الطرد أثناء إنشاء الشحنة، يرجى المحاولة مرة أخرى',
};

function mapReadableMessage(key, locale) {
  if (locale === 'ar' && Object.prototype.hasOwnProperty.call(arMessages, key)) {
    return arMessages[key];
  }
  const messages = {
    'validation.name_required': 'Name is required',
    'validation.account_type_invalid': 'Invalid account type',
    'validation.account_id_invalid': 'Invalid account ID',
    'validation.phone_number_required': 'Phone number is required',
    'validation.role_invalid': 'Invalid role',
    'validation.channel_invalid': 'Invalid OTP channel',
    'validation.otp_purpose_invalid': 'Invalid OTP purpose',
    'validation.otp_code_required': 'OTP code is required',
    'validation.refresh_token_required': 'Refresh token is required',

    'success.account_created': 'Account created successfully',
    'success.accounts_fetched': 'Accounts fetched successfully',
    'success.account_fetched': 'Account fetched successfully',
    'success.account_updated': 'Account updated successfully',
    'success.user_added_to_account': 'User added to account successfully',
    'success.members_fetched': 'Members fetched successfully',
    'success.otp_request_created': 'OTP request created successfully',
    'success.otp_verified': 'OTP verified successfully',
    'success.me': 'Profile loaded successfully',
    'account.user_already_member_of_account': 'User already belongs to this account',
    'account.last_active_admin_required': 'At least one active admin must remain in the account',
    'validation.user_email_already_in_use': 'Email is already in use by another user',
    'validation.user_phone_duplicate_conflict': 'Phone number is in use, please retry',
    'validation.phone_number_invalid': 'Invalid phone number format',
    'success.account_context_loaded': 'Account context loaded successfully',
    'account_context.missing_account_id': 'Missing account context',
    'account_context.account_not_found': 'Account not found',
    'account_context.forbidden_account': 'You do not have access to this account',
    'auth.forbidden': 'You do not have permission to perform this action',
    'validation.destination_type_invalid': 'Invalid destination type',
    'validation.parent_id_invalid': 'Invalid parent destination ID',
    'validation.destination_id_invalid': 'Invalid destination ID',
    'validation.destination_not_found': 'One or both destinations not found',
    'validation.destination_already_exists':
      'A destination with this name already exists under this parent',
    'validation.package_type_already_exists': 'A package type with this name already exists',
    'validation.package_type_key_already_exists': 'A package type with this key already exists',
    'validation.package_type_key_required': 'Package type key is required',
    'validation.package_type_key_invalid':
      'Package type key must start with a lowercase letter and contain only lowercase letters, digits, and underscores',
    'validation.package_type_name_plural_required': 'Package type plural name is required',
    'success.destination_created': 'Destination created successfully',
    'success.destinations_fetched': 'Destinations fetched successfully',
    'success.destination_fetched': 'Destination fetched successfully',
    'success.destination_updated': 'Destination updated successfully',
    'success.destination_deactivated': 'Destination deactivated successfully',
    'validation.package_type_id_invalid': 'Invalid package type ID',
    'validation.account_not_found': 'Account not found',
    'success.package_type_created': 'Package type created successfully',
    'success.package_types_fetched': 'Package types fetched successfully',
    'success.package_type_fetched': 'Package type fetched successfully',
    'success.package_type_updated': 'Package type updated successfully',
    'success.package_type_deactivated': 'Package type deactivated successfully',
    'validation.location_id_invalid': 'Invalid location ID',
    'validation.location_already_exists': 'Location already exists for this account',
    'validation.customer_account_location_limit_reached':
      'Customer accounts may have only one location',
    'validation.is_active_invalid': 'Invalid account status value',
    'validation.include_inactive_invalid': 'include_inactive must be either true or false',
    'validation.location_update_payload_invalid': 'Location update payload must be an object',
    'validation.location_update_field_not_allowed':
      'Location update payload contains unsupported fields',
    'success.location_created': 'Location created successfully',
    'success.locations_fetched': 'Locations fetched successfully',
    'success.location_fetched': 'Location fetched successfully',
    'success.location_updated': 'Location updated successfully',
    'success.location_deactivated': 'Location deactivated successfully',
    'auth.otp_max_attempts_reached': 'Too many incorrect attempts. Please request a new code.',
    'auth.invalid_otp_code': 'Incorrect code. Please try again.',
    'auth.invalid_credentials': 'Invalid login details. Please check your phone number and code.',
    'auth.invalid_or_expired_token': 'Your session has expired. Please log in again.',
    'auth.user_not_found': 'Your session has expired. Please log in again.',
    'auth.csrf_invalid': 'Your request could not be verified. Please refresh and try again.',
    'auth.too_many_attempts': 'Too many attempts. Please wait and try again.',
    'auth.resend_cooldown': 'A code was already sent. You can request another one shortly.',
    'auth.temporarily_unavailable':
      'Authentication is temporarily unavailable. Please try again shortly.',
    'auth.unauthorized_logout':
      'We could not end your session. Please sign in again, then try again.',
    'validation.ship_from_city_ids_must_be_array': 'ship_from_city_ids must be an array',
    'validation.ship_from_city_ids_invalid': 'One or more ship_from_city_ids values are invalid',
    'validation.deliver_to_city_ids_must_be_array': 'deliver_to_city_ids must be an array',
    'validation.deliver_to_city_ids_invalid': 'One or more deliver_to_city_ids values are invalid',
    'success.operator_settings_fetched': 'Operator settings fetched successfully',
    'success.operator_settings_updated': 'Operator settings updated successfully',
    'validation.shipment_not_found': 'Shipment not found',
    'validation.shipment_created_by_invalid': 'Invalid creator user ID',
    'validation.shipment_cod_amount_invalid': 'COD amount is invalid for the selected COD flag',
    'validation.shipment_legacy_lifecycle_unsupported':
      'Legacy shipment lifecycle is not supported for this operation',
    'validation.shipment_logistics_fulfillment_type_must_be_network':
      'Logistics accounts can only create network fulfillment shipments',
    'validation.shipment_logistics_origin_account_mismatch':
      'origin_account_id must match the active logistics account',
    'validation.shipment_logistics_origin_account_required':
      'origin_account_id is required for logistics account shipment creation',
    'validation.shipment_logistics_origin_account_not_found': 'Origin account was not found',
    'validation.shipment_logistics_origin_account_not_customer':
      'Origin account must be a customer account',
    'validation.operator_settings_not_configured': 'Operator settings are not configured',
    'validation.operator_settings_inactive': 'Operator settings are inactive',
    'validation.operator_settings_operator_account_invalid':
      'Operator settings require an active operator account',
    'validation.operator_settings_preferred_logistics_partner_invalid':
      'Preferred logistics partner must be an active logistics account',
    'validation.operator_settings_preferred_logistics_partner_inactive':
      'Preferred logistics partner is inactive',
    'validation.operator_settings_concurrent_upsert':
      'Another update arrived first — please reload your operator settings and try again',
    'validation.shipment_current_status_invalid': 'Invalid current_status value',
    'validation.shipment_current_holder_invalid': 'Invalid current_holder value',
    'validation.shipment_lifecycle_field_missing':
      'Shipment lifecycle fields are missing for assignment planning',
    'validation.shipment_fulfillment_type_invalid': 'Invalid fulfillment_type value',
    'validation.shipment_route_chain_invalid':
      'route_chain must be an object with a hops array containing only valid hops',
    'validation.shipment_routing_required':
      'Shipment requires explicit account-backed route_chain or local partner_id',
    'validation.shipment_route_chain_too_many_hops':
      'route_chain.hops exceeds the maximum supported hop count',
    'validation.shipment_route_chain_status_invalid':
      'route_chain hop status must be pending, active, completed, or cancelled',
    'validation.shipment_route_chain_active_singleton_violation':
      'route_chain may contain at most one active hop',
    'validation.shipment_route_chain_hop_account_invalid':
      'route_chain hop account_id must be a valid account ID',
    'validation.shipment_route_chain_hop_index_invalid':
      'route_chain hop index must be a unique non-negative integer',
    'validation.shipment_route_chain_hop_account_not_found':
      'route_chain hop account was not found',
    'validation.shipment_route_chain_hop_account_inactive': 'route_chain hop account is inactive',
    'validation.shipment_route_chain_hop_account_not_logistics':
      'route_chain hop account must be a logistics account',
    'validation.shipment_partner_route_chain_conflict':
      'partner_id and route_chain may coexist only when partner_id records traceability for the local partner that resolved to a route_chain hop account',
    'validation.shipment_routing_partner_invalid': 'partner_id must be a valid partner ID',
    'validation.shipment_routing_partner_not_found': 'Selected routing partner was not found',
    'validation.shipment_routing_partner_inactive': 'Selected routing partner is inactive',
    'validation.shipment_origin_account_context_mismatch':
      'origin_account_id must match active account context',
    'validation.shipment_handover_method_invalid': 'Invalid handover_method value',
    'validation.shipment_assignment_payload_invalid': 'Assignment payload must be a valid object',
    'validation.shipment_assignment_field_not_allowed':
      'Assignment payload contains unsupported fields',
    'validation.shipment_assignment_driver_user_id_required': 'driver_user_id is required',
    'validation.shipment_assignment_driver_user_id_invalid':
      'driver_user_id must be a valid user ID',
    'validation.shipment_assignment_type_required': 'assignment_type is required',
    'validation.shipment_assignment_type_invalid': 'Invalid assignment_type value',
    'validation.shipment_assignment_driver_invalid':
      'Driver must belong to the controlling account, have the driver role, and be active',
    'validation.shipment_terminal_not_assignable': 'Terminal shipments cannot be assigned',
    'validation.shipment_pickup_action_not_eligible':
      'Pickup is not the current available action for this shipment',
    'validation.shipment_pickup_action_role_invalid': 'This account role cannot record pickup',
    'validation.shipment_transfer_to_account_not_eligible':
      'Handover is not the current available action for this shipment',
    'validation.shipment_transfer_to_account_role_invalid':
      'This account role cannot record an account handover',
    'validation.shipment_transfer_to_account_no_receiver':
      'No expected receiver account is available for handover',
    'validation.shipment_receive_from_account_not_eligible':
      'Receipt confirmation is not the current available action for this shipment',
    'validation.shipment_receive_from_account_role_invalid':
      'This account role cannot record receipt confirmation',
    'validation.shipment_receive_from_account_not_expected_receiver':
      'Active account is not the expected receiver for this shipment',
    'validation.shipment_report_delivered_not_eligible':
      'Reporting delivery is not the current available action for this shipment',
    'validation.shipment_report_delivered_role_invalid': 'This account role cannot report delivery',
    'validation.shipment_report_handover_not_eligible':
      'Reporting handover is not the current available action for this shipment',
    'validation.shipment_report_handover_role_invalid':
      'This account role cannot report a handover',
    'validation.shipment_transfer_to_partner_not_eligible':
      'Partner handover is not the current available action for this shipment',
    'validation.shipment_transfer_to_partner_role_invalid':
      'This account role cannot record a partner handover',
    'validation.shipment_dispatch_to_driver_not_eligible':
      'Dispatching a driver is not the current available action for this shipment',
    'validation.shipment_take_custody_not_eligible':
      'Taking custody is not the current available action for this shipment',
    'validation.shipment_take_custody_role_invalid':
      'This account role cannot take custody of this shipment',
    'validation.shipment_origin_last_mile_handoff_not_eligible':
      'Accepting last-mile handoff is not the current available action for this shipment',
    'validation.shipment_origin_last_mile_handoff_role_invalid':
      'This account role cannot accept last-mile handoff',
    'validation.shipment_driver_workspace_not_eligible':
      'You are not eligible to view the driver workspace',
    'validation.shipment_driver_workspace_role_invalid':
      'This account role cannot view the driver workspace',
    'validation.shipment_logistics_workspace_not_eligible':
      'You are not eligible to view the logistics workspace',
    'validation.shipment_logistics_workspace_role_invalid':
      'This account role cannot view the logistics workspace',
    'validation.shipment_customer_workspace_not_eligible':
      'You are not eligible to view the customer workspace',
    'validation.shipment_customer_workspace_role_invalid':
      'This account role cannot view the customer workspace',
    'validation.shipment_customer_workspace_bucket_invalid': 'Invalid workspace bucket',
    'validation.shipment_customer_workspace_mode_invalid': 'Invalid mode',
    'validation.shipment_dispatch_to_driver_role_invalid':
      'This account role cannot dispatch a driver',
    'validation.shipment_dispatch_driver_user_id_required':
      'driver_user_id is required to dispatch a driver',
    'validation.shipment_dispatch_driver_invalid':
      'Selected driver must belong to the controlling account, have the driver role, and be active',
    'validation.shipment_confirm_delivery_not_eligible':
      'Confirming delivery is not the current available action for this shipment',
    'validation.shipment_confirm_delivery_role_invalid':
      'This account role cannot confirm delivery',
    'validation.shipment_confirm_delivery_run_required': 'You must start delivery run to confirm',
    'validation.shipment_confirm_delivery_run_expired':
      'Your delivery run has expired; start a new run before confirming delivery',
    'validation.shipment_start_delivery_run_role_invalid': 'Only drivers can start a delivery run',
    'validation.shipment_start_delivery_run_not_eligible':
      'You are not eligible to start a delivery run for this account',
    'validation.shipment_start_delivery_run_no_eligible_shipments':
      'No eligible shipments are currently held by you in this account',
    'validation.shipment_confirm_collection_not_eligible':
      'Confirming collection is not the current available action for this shipment',
    'validation.shipment_confirm_collection_role_invalid':
      'This account role cannot confirm collection',
    'validation.shipment_confirm_collection_location_invalid':
      'Collection location must belong to the active account and be active',
    'validation.shipment_transfer_to_location_not_eligible':
      'Transferring to a location is not the current available action for this shipment',
    'validation.shipment_transfer_to_location_role_invalid':
      'This account role cannot record a location transfer',
    'validation.shipment_transfer_to_location_location_invalid':
      'Selected location must belong to the active account and be active',
    'validation.shipment_action_payload_invalid': 'Action payload must be an object',
    'validation.shipment_action_field_not_allowed': 'Action payload contains unsupported fields',
    'validation.shipment_pickup_driver_user_id_required':
      'driver_user_id is required to record pickup',
    'validation.shipment_pickup_driver_invalid':
      'Selected driver must belong to the controlling account, have the driver role, and be active',
    'validation.shipment_holder_account_mismatch':
      'Active account does not control the shipment holder',
    'validation.shipment_driver_holder_mismatch':
      'Shipment is currently held by a different driver',
    'validation.shipment_collection_location_required':
      'A collection target is required for collection_location deliveries: provide collection_location_id or collection_partner_id',
    'validation.shipment_collection_location_not_found': 'Collection location was not found',
    'validation.shipment_collection_location_account_mismatch':
      'Collection location does not belong to the selected routing account',
    'validation.shipment_collection_location_inactive': 'Collection location is inactive',
    'validation.shipment_collection_location_city_mismatch':
      'Collection location city must match to_city_id',
    'validation.shipment_collection_location_local_partner_forbidden':
      'collection_location_id cannot be combined with off-platform partner routing without a compiled service-route plan',
    'validation.shipment_collection_target_ambiguous':
      'Provide exactly one collection target: collection_location_id or collection_partner_id, not both',
    'validation.shipment_collection_target_forbidden_for_to_address':
      'A collection target must not be set for to_address deliveries',
    'validation.shipment_collection_partner_not_found': 'Collection partner was not found',
    'validation.shipment_collection_partner_inactive': 'Collection partner is inactive',
    'validation.shipment_collection_partner_deleted': 'Collection partner has been deleted',
    'validation.shipment_collection_partner_linked_forbidden':
      'Collection partner must be an off-platform partner, not a linked on-platform partner',
    'validation.shipment_collection_partner_not_route_target':
      'Collection partner must be the final off-platform partner target of the shipment route',
    'validation.member_default_location_id_invalid':
      'default_location_id must be a valid location ID',
    'validation.member_default_location_id_forbidden':
      'default_ship_from_city_id is not accepted; send default_location_id instead',
    'validation.member_default_location_required':
      'Default location is required for this logistics account member',
    'validation.member_default_location_invalid_or_inactive':
      'Member default location is invalid or inactive',
    'validation.member_default_location_account_mismatch':
      'Member default location must belong to the membership account',
    'validation.member_default_location_destination_invalid':
      'Member default location must reference an active city destination',
    'validation.shipment_from_city_id_required': 'from_city_id is required for this shipment',
    'validation.shipment_from_city_id_member_default_location_mismatch':
      'from_city_id must match the active member default location city',
    'validation.shipment_origin_location_required':
      'No active origin location is configured for this account. Set up an origin location before creating shipments.',
    'validation.shipment_origin_location_ambiguous':
      'This account has more than one active origin location. Resolve the ambiguity before creating shipments.',
    'validation.shipment_origin_location_destination_invalid':
      'The origin location is missing a usable active city destination.',
    'validation.shipment_origin_location_phone_required':
      'The origin location is missing a valid sender phone number.',
    'validation.shipment_from_city_id_origin_location_mismatch':
      'from_city_id must match the city of the account origin location.',
    'validation.shipment_sender_forbidden_for_account_origin':
      'sender details are derived from the account origin location and must not be supplied for this account type.',
    'validation.shipment_from_city_not_found': 'From city was not found',
    'validation.shipment_from_city_not_city': 'From destination must be a city',
    'validation.shipment_from_city_not_active': 'From city is inactive',
    'validation.shipment_to_city_not_found': 'To city was not found',
    'validation.shipment_to_city_not_city': 'To destination must be a city',
    'validation.shipment_to_city_not_active': 'To city is inactive',
    'validation.shipment_package_type_not_found': 'Package type was not found',
    'validation.shipment_package_type_inactive': 'Package type is inactive',
    'validation.shipment_tracking_generation_failed': 'Failed to generate unique tracking ID',
    'validation.shipment_operation_failed': 'Shipment operation failed',
    'validation.shipment_payload_invalid': 'Shipment payload must be a valid object',
    'validation.shipment_forbidden_field': 'Payload contains forbidden shipment fields',
    'validation.shipment_sender_forbidden_field':
      'Sender snapshot contains forbidden fields. Sender is a person — only name, phone, contact_id, company_name, and external_id are allowed.',
    'validation.shipment_recipient_forbidden_field':
      'Recipient snapshot contains forbidden fields. Recipient is a person — only name, phone, contact_id, company_name, and external_id are allowed.',
    'validation.shipment_event_payload_invalid': 'Event command payload must be a valid object',
    'validation.shipment_event_field_not_allowed':
      'Event command payload contains unsupported fields',
    'validation.shipment_event_event_type_required': 'event_type is required',
    'validation.shipment_event_event_type_invalid':
      'event_type must be one of: picked_up, transferred, out_for_delivery, delivered',
    'validation.shipment_event_confirmation_state_required': 'confirmation_state is required',
    'validation.shipment_event_confirmation_state_invalid':
      'confirmation_state must be either reported or confirmed',
    'validation.shipment_event_corrects_event_id_forbidden': 'corrects_event_id is not supported',
    'validation.shipment_event_from_holder_required': 'from_holder is required',
    'validation.shipment_event_to_holder_required': 'to_holder is required',
    'validation.shipment_event_from_holder_holder_type_invalid':
      'from_holder.holder_type is invalid',
    'validation.shipment_event_to_holder_holder_type_invalid': 'to_holder.holder_type is invalid',
    'validation.shipment_event_from_holder_unknown_field':
      'from_holder contains unsupported fields',
    'validation.shipment_event_to_holder_unknown_field': 'to_holder contains unsupported fields',
    'validation.shipment_event_from_holder_account_id_required':
      'from_holder.account_id is required for an account holder',
    'validation.shipment_event_to_holder_account_id_required':
      'to_holder.account_id is required for an account holder',
    'validation.shipment_event_from_holder_user_id_required':
      'from_holder.user_id is required for a driver holder',
    'validation.shipment_event_to_holder_user_id_required':
      'to_holder.user_id is required for a driver holder',
    'validation.shipment_event_from_holder_location_id_required':
      'from_holder.location_id is required for a location holder',
    'validation.shipment_event_to_holder_location_id_required':
      'to_holder.location_id is required for a location holder',
    'validation.shipment_event_from_holder_partner_id_required':
      'from_holder.partner_id is required for a partner holder',
    'validation.shipment_event_to_holder_partner_id_required':
      'to_holder.partner_id is required for a partner holder',
    'validation.shipment_event_from_holder_person_holder_authority_forbidden':
      'sender/recipient from_holder must not carry account_id, location_id, or partner_id',
    'validation.shipment_event_to_holder_person_holder_authority_forbidden':
      'sender/recipient to_holder must not carry account_id, location_id, or partner_id',
    'validation.shipment_event_from_holder_holder_ref_not_allowed':
      'from_holder carries a reference id that is not allowed for this holder_type',
    'validation.shipment_event_to_holder_holder_ref_not_allowed':
      'to_holder carries a reference id that is not allowed for this holder_type',
    'validation.shipment_event_no_standing':
      'Active account does not have standing to record events on this shipment',
    'validation.shipment_event_sequence_conflict':
      'Could not allocate a unique event sequence_no after multiple attempts',
    'success.shipment_event_recorded': 'Shipment event recorded',
    'validation.sender_required': 'Sender object is required',
    'validation.sender_name_required': 'Sender name is required',
    'validation.sender_phone_required': 'Sender phone is required',
    'validation.recipient_required': 'Recipient object is required',
    'validation.recipient_name_required': 'Recipient name is required',
    'validation.recipient_phone_required': 'Recipient phone is required',
    'validation.from_city_id_invalid': 'Invalid from_city_id',
    'validation.to_city_id_invalid': 'Invalid to_city_id',
    'validation.delivery_type_invalid': 'Invalid delivery_type value',
    'validation.handover_method_invalid': 'Invalid handover_method value',
    'validation.address_required_for_delivery': 'address is required for to_address deliveries',
    'validation.package_count_invalid': 'package_count must be an integer of 1 or more',
    'validation.is_cod_invalid': 'is_cod must be a boolean',
    'validation.unit_price_invalid': 'unit_price must be a non-negative number',
    'validation.total_amount_invalid': 'total_amount must be a non-negative number',
    'validation.shipment_id_invalid': 'Invalid shipment ID',
    'validation.shipment_tracking_id_invalid': 'tracking_id must be a 12-digit numeric string',
    'validation.limit_invalid': 'limit must be an integer between 1 and 100',
    'validation.page_invalid': 'page must be an integer greater than or equal to 1',
    'validation.regenerate_invalid': 'regenerate must be a boolean',
    'validation.shipment_labels_generation_in_progress':
      'Label generation is already in progress for this shipment',
    'validation.shipment_labels_lock_lost':
      'Label generation lock was lost during processing; please retry',
    'validation.shipment_labels_partial_state':
      'Shipment labels are in a partial state; use regenerate=true to recover',
    'validation.shipment_labels_not_found':
      'Shipment or shipment packages were not found for label generation',
    'validation.shipment_label_render_timeout': 'Shipment label rendering timed out',
    'validation.shipment_label_template_failed': 'Shipment label template processing failed',
    'validation.shipment_label_barcode_failed': 'Shipment label barcode generation failed',
    'validation.shipment_label_qrcode_failed': 'Shipment label QR code generation failed',
    'validation.shipment_label_storage_failed': 'Shipment label storage failed',
    'validation.shipment_label_package_count_mismatch':
      'Shipment package count does not match the number of packages provided',
    'validation.shipment_label_generation_failed': 'Shipment label generation failed',
    'validation.shipment_labels_cancelled_not_allowed':
      'Shipment labels cannot be generated for cancelled shipments',
    'validation.shipment_labels_package_indices_not_supported':
      'package_indices is not supported for shipment label generation in v1',
    'success.shipment_created': 'Shipment created successfully',
    'success.shipment_fetched': 'Shipment fetched successfully',
    'success.shipments_fetched': 'Shipments fetched successfully',
    'success.shipment_assigned': 'Shipment assignment updated successfully',
    'success.shipment_unassigned': 'Shipment assignment cleared successfully',
    'success.shipment_labels_generated': 'Shipment labels generated successfully',
    'success.shipment_received_at_location': 'Shipment received at location successfully',
    'success.shipment_handed_over_to_account': 'Shipment handed over to account successfully',
    'success.shipment_dispatched_to_driver': 'Shipment dispatched to driver successfully',
    'success.shipment_delivered_to_recipient': 'Shipment delivered to recipient successfully',
    'success.shipment_delivery_run_started': 'Delivery run started successfully',
    'success.shipment_custody_taken': 'Custody taken successfully',
    'success.shipment_origin_last_mile_handoff_accepted': 'Last-mile handoff accepted successfully',
    'success.shipments_driver_workspace_fetched': 'Driver workspace fetched successfully',
    'success.shipments_logistics_workspace_fetched': 'Logistics workspace fetched successfully',
    'success.shipments_customer_workspace_fetched': 'Customer workspace fetched successfully',

    'shipment.view.restriction_message': 'Some details are limited based on your access.',
    'shipment.read_only.completed': 'This shipment is completed.',
    'shipment.read_only.not_involved':
      'You can view tracking details, but this shipment is handled by another account.',
    'shipment.read_only.not_your_turn': 'No action is needed from your account right now.',
    'shipment.read_only.wrong_location':
      'This shipment is linked to your account, but not this location.',
    // Backend-owned account-type labels (customer | logistics | operator)
    // emitted as DisplayValues by the account/membership payloads
    // (Translation Ownership Law 2/3) — clients render verbatim.
    'account_type.customer': 'Customer',
    'account_type.logistics': 'Logistics',
    'account_type.operator': 'Operator',
    'account_type.unavailable': 'Account type unavailable',

    'role.admin': 'Admin',
    'role.operations': 'Operations',
    'role.driver': 'Driver',
    'role.unavailable': 'Role unavailable',

    'shipment.status.unavailable': 'Shipment status unavailable',
    'shipment.delivery_requirement.cod_required': 'COD required',
    'shipment.city.origin_unavailable': 'Origin unavailable',
    'shipment.city.destination_unavailable': 'Destination unavailable',
    'shipment.package_summary.generic_singular': 'package',
    'shipment.package_summary.generic_plural': 'packages',
    'shipment.status.created': 'Shipment Created',
    'shipment.status.awaiting_pickup': 'Awaiting Pickup',
    'shipment.status.ready_for_collection': 'Ready for Collection',
    'shipment.status.in_transit': 'In Transit',
    'shipment.status.out_for_delivery': 'Out for Delivery',
    'shipment.status.delivery_failed': 'Delivery Failed',
    'shipment.status.delivered': 'Delivered',
    'shipment.status.returning': 'Returning',
    'shipment.status.returned': 'Returned',
    'shipment.status.cancelled': 'Cancelled',
    'shipment.holder.account': 'Account',
    'shipment.holder.driver': 'Driver',
    'shipment.holder.location': 'Location',
    'shipment.holder.partner': 'Partner',
    'shipment.holder.sender': 'Sender',
    'shipment.holder.recipient': 'Recipient',
    'shipment.customer_workspace.mode.private_fleet': 'Private Fleet',
    'shipment.customer_workspace.mode.carrier': 'Carrier',
    'shipment.customer_workspace.holder.at_facility': 'At facility',
    'shipment.handover_method.request_pickup': 'Request pickup',
    'shipment.handover_method.drop_off': 'Drop off',
    'shipment.delivery_type.to_address': 'To address',
    'shipment.delivery_type.collection_location': 'Collection location',

    // Driver self-pickup descriptor labels emitted by both detail
    // `next_action` and the scanner action envelope. Backend-owned
    // (Translation Ownership Law 2) — clients render verbatim.
    'shipment.action.driver_pickup_for_delivery': 'Pick Up For Delivery',
    'shipment.action.driver_pickup_for_dropoff': 'Pick Up For Dropoff',
    'shipment.action.confirm_delivery': 'Confirm Delivery',
    'shipment.action.confirm_pickup': 'Confirm Pickup',
    'shipment.action.record_pickup': 'Record Pickup',
    'shipment.action.input.picked_up_by': 'Picked up by',
    'shipment.action.confirm_receipt': 'Confirm Receipt',
    'shipment.action.report_delivered': 'Report Delivered',
    'shipment.action.report_collected': 'Report Collected',
    'shipment.action.report_handover': 'Report Handover',
    'shipment.action.confirm_handover': 'Confirm Handover',
    'shipment.action.dispatch_to_driver': 'Dispatch to Driver',
    'shipment.action.input.dispatch_to': 'Dispatch to',
    'shipment.action.transfer_to_location': 'Transfer to Location',
    'shipment.action.drop_at_location': 'Drop at Location',
    'shipment.action.confirm_collection': 'Confirm Collection',
    'shipment.action.take_custody_delivery': 'Take Over Delivery',
    'shipment.action.take_custody_dropoff': 'Take Over Drop-off',
    'shipment.action.take_custody_handover': 'Take Over Handover',
    'shipment.action.accept_last_mile_handoff': 'Accept Last-Mile Handoff',

    // Driver workspace task labels and disabled reasons. Backend-owned
    // (Translation Ownership Law 2) — clients render verbatim.
    'shipment.workspace.task.deliver': 'Deliver',
    'shipment.workspace.task.drop_off': 'Drop Off',
    'shipment.workspace.disabled.run_required_to_confirm': 'You must start delivery run to confirm',
    'shipment.workspace.disabled.run_required_to_drop_off':
      'You must start delivery run to drop off',
    'shipment.workspace.disabled.delivery_not_started':
      'Delivery has not started for this shipment yet',
    'shipment.workspace.bucket.incoming': 'Incoming',
    'shipment.workspace.bucket.at_facility': 'At Facility',
    'shipment.workspace.bucket.on_route': 'On Route',
    'shipment.workspace.bucket.last_mile': 'Last Mile',
    'shipment.workspace.bucket.completed': 'Completed',
    'shipment.workspace.state.ready_to_receive': 'Ready to receive',
    'shipment.workspace.state.on_the_way': 'On the way',
    'shipment.workspace.state.waiting_upstream': 'Waiting upstream',
    'shipment.workspace.state.at_facility': 'At facility',
    'shipment.workspace.state.on_route': 'On route',
    'shipment.workspace.state.out_for_delivery': 'Out for delivery',
    'shipment.workspace.state.ready_for_collection': 'Ready for Collection',
    'shipment.workspace.state.completed': 'Completed',
    'shipment.workspace.attention.receipt_pending': 'Receipt pending',

    'shipment.timeline.created': 'Shipment created',
    'shipment.timeline.picked_up': 'Picked up',
    'shipment.timeline.handed_to_shipping_partner': 'Handed to shipping partner',
    'shipment.timeline.heading_to_destination_city': 'Heading to destination city',
    'shipment.timeline.arrived_at_destination_city': 'Arrived at destination city',
    'shipment.timeline.out_for_delivery': 'Out for delivery',
    'shipment.timeline.ready_for_collection': 'Ready for Collection',
    'shipment.timeline.delivered': 'Delivered',
    'shipment.timeline.collected': 'Collected',
    'shipment.timeline.receipt.confirmed': 'Receipt confirmed',
    'shipment.timeline.receipt.inferred': 'Receipt inferred',
    'shipment.timeline.inferred_from.driver_action': 'Inferred from driver action',

    'validation.contact_not_found': 'Contact not found',
    'validation.contact_id_invalid': 'Invalid contact ID',
    'validation.contact_account_required': 'Active account context is required for contacts',
    'validation.contact_name_required': 'Contact name is required',
    'validation.contact_phone_required': 'Contact phone number is required',
    'validation.contact_phone_invalid': 'Invalid contact phone number format',
    'validation.contact_duplicate_phone': 'A contact with this phone number already exists',
    'validation.contact_duplicate_external_id':
      'A contact with this external_id already exists in this account',
    'validation.contact_external_id_phone_conflict':
      'Submitted external_id and phone resolve to different contacts in this account',
    'validation.contact_external_id_mismatch':
      'Submitted external_id does not match the selected contact external_id',
    'validation.contact_payload_invalid': 'Contact payload must be a valid object',
    'validation.contact_update_field_not_allowed':
      'Contact update payload contains unsupported fields',
    'validation.contact_phone_mismatch':
      'Submitted phone does not match the selected contact phone',
    'validation.shipment_sender_contact_id_invalid': 'sender_contact_id must be a valid contact ID',
    'validation.shipment_recipient_contact_id_invalid':
      'recipient_contact_id must be a valid contact ID',
    'validation.shipment_sender_external_id_invalid':
      'sender_external_id must be a non-empty string',
    'validation.shipment_recipient_external_id_invalid':
      'recipient_external_id must be a non-empty string',
    'validation.shipment_sender_contact_not_found':
      'Sender contact was not found in the active account',
    'validation.shipment_recipient_contact_not_found':
      'Recipient contact was not found in the active account',
    'validation.shipment_sender_contact_phone_mismatch':
      'Submitted sender phone does not match sender_contact_id phone',
    'validation.shipment_recipient_contact_phone_mismatch':
      'Submitted recipient phone does not match recipient_contact_id phone',
    'validation.shipment_sender_external_id_phone_conflict':
      'Submitted sender external_id and phone resolve to different contacts in this account',
    'validation.shipment_recipient_external_id_phone_conflict':
      'Submitted recipient external_id and phone resolve to different contacts in this account',
    'validation.shipment_sender_external_id_mismatch':
      'Submitted sender external_id does not match the selected sender contact external_id',
    'validation.shipment_recipient_external_id_mismatch':
      'Submitted recipient external_id does not match the selected recipient contact external_id',
    'validation.shipment_sender_external_id_taken':
      'Submitted sender external_id is already used by another contact in this account',
    'validation.shipment_recipient_external_id_taken':
      'Submitted recipient external_id is already used by another contact in this account',
    'validation.shipment_sender_external_id_not_on_contact':
      'Submitted sender external_id is not set on the resolved sender contact; set it via the contacts API first',
    'validation.shipment_recipient_external_id_not_on_contact':
      'Submitted recipient external_id is not set on the resolved recipient contact; set it via the contacts API first',
    'validation.shipment_sender_contact_persistence_conflict':
      'Sender contact write conflict during shipment create; please retry',
    'validation.shipment_recipient_contact_persistence_conflict':
      'Recipient contact write conflict during shipment create; please retry',
    'validation.shipment_contact_persistence_conflict':
      'Contact write conflict during shipment create; please retry',
    'validation.shipment_package_tracking_id_conflict':
      'A package tracking id conflicted during shipment create; please retry',
    'validation.shipment_package_index_conflict':
      'A package index conflicted during shipment create; please retry',

    'success.contact_created': 'Contact created successfully',
    'success.contacts_fetched': 'Contacts fetched successfully',
    'success.contact_updated': 'Contact updated successfully',
    'success.contact_deleted': 'Contact deleted successfully',

    'validation.partner_not_found': 'Partner not found',
    'validation.partner_id_invalid': 'Invalid partner ID',
    'validation.partner_name_required': 'Partner name is required',
    'validation.partner_linked_phone_not_editable':
      'This partner is linked to an account; its phone number is no longer editable',
    'validation.partner_phone_invalid': 'Invalid partner phone number format',
    'validation.partner_duplicate_phone': 'A partner with this phone number already exists',
    'validation.partner_payload_invalid': 'Partner payload must be a valid object',
    'validation.partner_update_field_not_allowed':
      'Partner update payload contains unsupported fields',
    'validation.partner_linked_account_invalid': 'Linked account was not found',
    'validation.partner_linked_account_not_logistics': 'Linked account must be a logistics account',
    'validation.partner_linked_account_inactive': 'Linked account is inactive',
    'validation.partner_link_target_account_not_found': 'Target account was not found',
    'validation.partner_link_target_account_inactive': 'Target account is inactive',
    'validation.partner_link_target_account_not_logistics':
      'Target account must be a logistics account',
    'validation.partner_relink_forbidden':
      'Partner is already linked to an account; unlink before linking to a different account',
    'validation.partner_link_service_route_conversion_conflict':
      'Linking would create a conflicting service-route template (the linked account already appears as the route owner or as another account hop on the same template)',
    'validation.partner_link_service_route_conversion_zero_branches_in_destination':
      'Cannot link: the target account has no active location in the destination city of one of the affected service routes. Add a location for that city, then retry',
    'validation.partner_link_service_route_conversion_requires_exact_branch':
      'Cannot link: the target account has multiple active locations in the destination city of one of the affected service routes. Edit those route templates to pick the exact branch, then retry',

    'success.partner_created': 'Partner created successfully',
    'success.partners_fetched': 'Partners fetched successfully',
    'success.partner_fetched': 'Partner fetched successfully',
    'success.partner_updated': 'Partner updated successfully',
    'success.partner_deleted': 'Partner deleted successfully',
    'success.partner_link_candidates_fetched': 'Partner link candidates fetched successfully',
    'success.partner_account_linked': 'Partner account link updated successfully',

    'validation.service_route_not_found': 'Service route was not found',
    'validation.service_route_id_invalid': 'Invalid service route ID',
    'validation.service_route_payload_invalid': 'Service route payload must be a valid object',
    'validation.service_route_update_payload_invalid':
      'Service route update payload must be a non-empty object',
    'validation.service_route_update_field_not_allowed':
      'Service route update payload contains unsupported fields',
    'validation.service_route_origin_location_id_invalid': 'Invalid origin_location_id',
    'validation.service_route_destination_city_id_invalid': 'Invalid destination_city_id',
    'validation.service_route_origin_location_not_found': 'Origin location was not found',
    'validation.service_route_origin_location_inactive': 'Origin location is inactive',
    'validation.service_route_origin_location_not_logistics':
      'Origin location must belong to a logistics account',
    'validation.service_route_destination_not_found': 'Destination city was not found',
    'validation.service_route_destination_not_city': 'Destination must be a city',
    'validation.service_route_destination_inactive': 'Destination city is inactive',
    'validation.service_route_template_empty':
      'Service route template must contain at least one hop',
    'validation.service_route_template_too_long':
      'Service route template exceeds the maximum hop count',
    'validation.service_route_template_hop_invalid': 'Service route template hop is invalid',
    'validation.service_route_template_hop_index_invalid':
      'Service route template hop index must be a unique sequential integer starting at 0',
    'validation.service_route_template_hop_type_invalid':
      'Service route template hop type must be account, location, or partner',
    'validation.service_route_template_hop_account_id_invalid': 'Invalid hop account_id',
    'validation.service_route_template_hop_location_id_invalid': 'Invalid hop location_id',
    'validation.service_route_template_hop_partner_id_invalid': 'Invalid hop partner_id',
    'validation.service_route_template_hop_account_id_required':
      'account_id is required for this hop type',
    'validation.service_route_template_hop_location_id_required':
      'location_id is required for location hops',
    'validation.service_route_template_hop_partner_id_required':
      'partner_id is required for partner hops',
    'validation.service_route_template_hop_extraneous_ref':
      'Template hop contains references that do not match its type',
    'validation.service_route_template_hop_unknown_field':
      'Template hop contains a field that is not allowed for its type',
    'validation.service_route_template_owner_account_duplicate':
      'Route template cannot include the owner account as a hop',
    'validation.service_route_template_hop_account_not_found': 'Template hop account was not found',
    'validation.service_route_template_hop_account_not_logistics':
      'Template hop account must be an active logistics account',
    'validation.service_route_template_hop_location_not_found':
      'Template hop location was not found',
    'validation.service_route_template_hop_location_inactive': 'Template hop location is inactive',
    'validation.service_route_template_hop_location_account_mismatch':
      'Template hop location does not belong to the supplied account',
    'validation.service_route_template_hop_location_destination_mismatch':
      'Template hop location destination city does not match the route destination city',
    'validation.service_route_template_hop_partner_not_found': 'Template hop partner was not found',
    'validation.service_route_template_hop_partner_inactive':
      'Template hop partner is inactive or deleted',
    'validation.service_route_template_hop_partner_account_mismatch':
      'Template hop partner must belong to the route owner account',
    'validation.service_route_template_hop_partner_linked_forbidden':
      'Linked partners are represented as account hops; partner hops are reserved for off-platform partners',
    'validation.service_route_template_hop_account_zero_branches_in_destination':
      'The selected account for the final hop has no active location in the route destination city. Add a location for that city before saving',
    'validation.service_route_template_hop_account_requires_exact_branch':
      'The selected account for the final hop has multiple active locations in the route destination city. Pick the exact branch and submit the final hop as a location hop',
    'validation.service_route_from_city_id_required': 'from_city_id is required',
    'validation.service_route_to_city_id_required': 'to_city_id is required',
    'validation.service_route_duplicate_active': 'An identical active service route already exists',
    'validation.service_route_duplicate_inactive':
      'An identical service route already exists but is inactive. Reactivate it instead of creating a new one',
    'validation.shipment_service_route_required':
      'service_route_id is required for network shipments',
    'validation.shipment_service_route_id_invalid': 'Invalid service_route_id',
    'validation.shipment_service_route_not_found': 'Selected service route was not found',
    'validation.shipment_service_route_inactive': 'Selected service route is inactive',
    'validation.shipment_service_route_origin_city_mismatch':
      "Service route's origin city does not match the shipment origin",
    'validation.shipment_service_route_origin_location_mismatch':
      "Service route's origin location must equal the active member's default location",
    'validation.shipment_service_route_cross_account':
      'Logistics accounts may only consume service routes they own',
    'validation.shipment_service_route_unsupported_template':
      'Service route template includes hops that are not yet supported for shipment create',
    'validation.shipment_service_route_forbidden_for_private':
      'service_route_id is not allowed for private fulfillment shipments',
    'success.service_route_created': 'Service route created successfully',
    'success.service_routes_fetched': 'Service routes fetched successfully',
    'success.service_route_fetched': 'Service route fetched successfully',
    'success.service_route_updated': 'Service route updated successfully',
    'success.service_route_deactivated': 'Service route deactivated successfully',
    'success.service_route_availability_fetched': 'Service route availability fetched successfully',

    // Backend-owned service-route list DisplayValues (handler type,
    // the official-partner badge, and active/inactive status) emitted
    // by GET /service-routes (Translation Ownership Law 3) — clients
    // render `.label` verbatim and use `key` only for branching/icons.
    'service_route.handler_type.location': 'Location',
    'service_route.handler_type.partner': 'Shipping Partner',
    'service_route.official': 'Official Partner',
    'service_route.status.active': 'Active',
    'service_route.status.inactive': 'Inactive',
  };

  return messages[key] || key;
}

module.exports = {
  mapReadableMessage,
};
